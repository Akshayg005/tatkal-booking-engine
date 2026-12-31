import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { isTooSlow, refuseWhenBusy, type ImpatientPool } from '../db.ts';
import { WrongSignature, noticeBadRequests } from '../errors.ts';
import { isSigned } from '../payment-signature.ts';
import { isReadable, recordPayment, type Payment } from '../payments.ts';
import { NO_FIELDS } from '../route-rules.ts';

type Message = Payment & { type: 'payment.succeeded' | 'payment.failed' };

const PAYMENT_NUMBER = '^[A-Za-z0-9_-]{1,64}$';
const message = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'paymentId', 'bookingId', 'amountPaise'],
  properties: {
    type: { type: 'string', enum: ['payment.succeeded', 'payment.failed'] },
    paymentId: { type: 'string', pattern: PAYMENT_NUMBER },
    bookingId: { type: 'string' }, // Any text. If it is not the id of a booking, the payment is refunded.
    amountPaise: { type: 'integer', minimum: 1, maximum: 2_147_483_647 },
  },
};
const headers = { type: 'object', required: ['payment-signature'], properties: { 'payment-signature': { type: 'string' } } };
const received = {
  type: 'object', additionalProperties: false, required: ['status'], properties: { status: { type: 'string', enum: ['received'] } },
};

/**
 * Where the payment provider reports payments (0017). Its signature covers the exact bytes, so they are checked before anything
 * reads them as JSON. This is an area of its own, so that all other routes keep the normal reader.
 */
export function addPaymentRoutes(app: FastifyInstance, pool: ImpatientPool, secret: string): void {
  void app.register((area, _options, done) => {
    const signed = new WeakSet<object>();
    const readJson = area.getDefaultJsonParser('error', 'error');
    area.removeAllContentTypeParsers();
    area.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body: Buffer, parsed) => {
      if (!isSigned('payment', secret, body, request.headers['payment-signature'])) return parsed(new WrongSignature());
      signed.add(request);
      void readJson(request, body.toString('utf8'), parsed);
    });
    // A request without a body never gets to the reader above.
    area.addHook('preValidation', (request, _reply, next) => next(signed.has(request) ? undefined : new WrongSignature()));

    // Somebody paid, but we cannot even store it, so a person has to look at it.
    noticeBadRequests(area, (request) => {
      const { type, paymentId } = (request.body ?? {}) as Record<string, unknown>; // Signed, but not checked.
      if (!signed.has(request) || type === 'payment.failed') return;
      const known = typeof paymentId === 'string' && new RegExp(PAYMENT_NUMBER).test(paymentId);
      request.log.error({ paymentId: known ? paymentId : undefined }, 'a signed payment message cannot be used, so its payment is not refunded');
    });

    area.post<{ Body: Message }>('/payments/messages', {
      schema: { querystring: NO_FIELDS, headers, body: message, response: { 200: received } }, preHandler: refuseWhenBusy(pool),
    }, async (request) => {
      const { type, ...payment } = request.body;
      const { paymentId } = payment;
      // A failed payment changes nothing: the hold runs on, and the buyer may try again. So the order of messages does not matter.
      const result = type === 'payment.failed' ? 'failed' : await store(pool, payment, request.log);
      if (typeof result === 'object') {
        request.log.error({ paymentId, stored: forLog(result), refused: forLog(payment) }, 'the provider used one payment number for two payments');
      } else {
        request.log.info({ result }, 'payment message');
        if (result === 'refund' && !isReadable(payment.bookingId)) request.log.error({ paymentId }, 'a payment without a readable booking id is refunded');
      }
      return { status: 'received' };
    });
    done();
  });
}

async function store(pool: ImpatientPool, payment: Payment, log: FastifyBaseLogger) {
  try {
    return await recordPayment(pool, payment);
  } catch (error) {
    // The provider hears "busy" and sends it again. If that never helps, somebody has paid for nothing, so a person has to see it (SEC-051).
    if (isTooSlow(error)) log.error({ paymentId: payment.paymentId }, 'a payment could not be stored in time');
    throw error;
  }
}

/** Enough of the booking id to find the booking. The rest of it cannot be guessed, and whoever knows it can cancel the booking (SEC-017). */
function forLog({ bookingId, amountPaise }: Payment) {
  return { bookingStartsWith: bookingId?.slice(0, 18), amountPaise };
}
