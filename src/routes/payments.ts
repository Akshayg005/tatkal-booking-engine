import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { WrongSignature } from '../errors.ts';
import { isSigned } from '../payment-signature.ts';
import { recordPayment, type Payment } from '../payments.ts';
import { NO_FIELDS } from '../route-rules.ts';

type Message = Payment & { type: 'payment.succeeded' | 'payment.failed' };

const message = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'paymentId', 'bookingId', 'amountPaise'],
  properties: {
    type: { type: 'string', enum: ['payment.succeeded', 'payment.failed'] },
    paymentId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' },
    bookingId: { type: 'string', format: 'uuid' },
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
export function addPaymentRoutes(app: FastifyInstance, pool: Pool, secret: string): void {
  void app.register((area, _options, done) => {
    const signed = new WeakSet<object>();
    const readJson = area.getDefaultJsonParser('error', 'error');
    area.removeAllContentTypeParsers();
    area.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body: Buffer, parsed) => {
      if (!isSigned(secret, body, request.headers['payment-signature'])) return parsed(new WrongSignature());
      signed.add(request);
      void readJson(request, body.toString('utf8'), parsed);
    });
    // A request without a body never gets to the reader above.
    area.addHook('preValidation', (request, _reply, next) => next(signed.has(request) ? undefined : new WrongSignature()));

    area.post<{ Body: Message }>('/payments/messages', {
      schema: { querystring: NO_FIELDS, headers, body: message, response: { 200: received } },
    }, async (request) => {
      const { type, ...payment } = request.body;
      // A failed payment changes nothing: the hold runs on, and the buyer may try again. So the order of messages does not matter.
      const result = type === 'payment.failed' ? 'failed' : await recordPayment(pool, payment);
      if (result === 'contradiction') request.log.error({ paymentId: payment.paymentId }, 'the provider used one payment number for two payments');
      else request.log.info({ result }, 'payment message');
      return { status: 'received' };
    });
    done();
  });
}
