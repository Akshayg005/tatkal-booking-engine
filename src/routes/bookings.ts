import type { FastifyInstance, FastifyReply, preHandlerAsyncHookHandler } from 'fastify';
import { book, cancelBooking, findBooking, type BookingRefusal, type NewBooking } from '../bookings.ts';
import { refuseWhenBusy, type Pools } from '../db.ts';
import { NO_FIELDS } from '../route-rules.ts';

const text = { type: 'string' };
// The format alone also accepts "urn:uuid:" in front, which PostgreSQL does not.
const uuid = { type: 'string', format: 'uuid', maxLength: 36 };
const train = { type: 'string', pattern: '^[0-9]{5}$' };
const station = { type: 'string', pattern: '^[A-Z]{1,5}$' };

const newBooking = {
  type: 'object',
  additionalProperties: false,
  required: ['train', 'date', 'class', 'from', 'to', 'passengerName'],
  properties: {
    train,
    // The format alone accepts the year 0000, which PostgreSQL does not have.
    date: { type: 'string', format: 'date', pattern: '^20' },
    class: { type: 'string', enum: ['SL', '3A', '2A', '1A'] },
    from: station,
    to: station,
    waitlist: { type: 'boolean' },
    // Starts with a letter, in any script. No line breaks, no broken text (U+FFFD), and nothing invisible (DI) except
    // the two characters that join letters in Indian scripts (U+200C and U+200D).
    passengerName: {
      type: 'string', maxLength: 100, pattern: '^(?!\\p{DI})\\p{L}(?:[^\\p{C}\\p{DI}\\p{Zl}\\p{Zp}\\ufffd]|[\\u200c\\u200d])*$',
    },
  },
};
// The client makes one key for every booking it wants, and sends it again with every repeat. Only the random versions of a UUID (4
// and 7), because whoever can guess a key can get its booking.
const headers = {
  type: 'object',
  required: ['idempotency-key'],
  properties: {
    'idempotency-key': { ...uuid, pattern: '^.{14}[47]' },
    'queue-ticket': { type: 'string', maxLength: 200 }, // A wrong one counts as none, so it is no error (0022).
  },
};
// Fastify checks only the body of an answer, so the header queue-ticket cannot be declared here. The waiting room adds it to every answer of
// this route from the moment the request has a number (0022).
const queued = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'ahead', 'askAgainInSeconds', 'ticket'],
  properties: { status: text, ahead: { type: 'integer' }, askAgainInSeconds: { type: 'integer' }, ticket: text },
};
const booking = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'status', 'train', 'date', 'from', 'to', 'class'],
  properties: {
    id: text, status: text, train: text, date: text, from: text, to: text, class: text, coach: text,
    berth: { type: 'integer' }, farePaise: { type: 'integer' }, holdExpiresAt: text,
  },
};
const bookingId = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: uuid },
};

const REFUSALS: Record<BookingRefusal, { status: number; message: string }> = {
  no_such_train: { status: 404, message: 'This train does not run on this date.' },
  no_such_journey: { status: 400, message: 'This train does not go from the first station to the second.' },
  sold_out: { status: 409, message: 'No berth in this class is free for the whole journey. If you ask again, keep the same key. To wait for one, add "waitlist": true.' },
  just_sold: { status: 409, message: 'Other buyers were faster. Please send the same request again, with the same key.' },
  key_reused: { status: 422, message: 'This key was used for a different booking. Use a new key for every booking.' },
};

interface BookingOptions {
  holdSeconds?: number | undefined;
  takeTurn: preHandlerAsyncHookHandler | false; // Whoever has to wait in the waiting room gets no further than this.
}

export function addBookingRoutes(app: FastifyInstance, { sales, joining, buyers }: Pools, { holdSeconds, takeTurn }: BookingOptions): void {
  app.post<{ Body: NewBooking; Headers: { 'idempotency-key': string } }>('/bookings', {
    schema: { querystring: NO_FIELDS, headers, body: newBooking, response: { 201: booking, 202: queued } },
    preHandler: [...(takeTurn ? [takeTurn] : []), refuseWhenBusy(sales)],
  }, async (request, reply) => {
    const result = await book(sales, request.body, request.headers['idempotency-key'], { holdSeconds, line: joining });
    if (typeof result !== 'string') return reply.code(201).send(result);
    const { status, message } = REFUSALS[result];
    return reply.code(status).send({ error: result, message });
  });

  app.get<{ Params: { id: string } }>('/bookings/:id', {
    schema: { querystring: NO_FIELDS, params: bookingId, response: { 200: booking } }, preHandler: refuseWhenBusy(buyers),
  }, async (request, reply) => await findBooking(buyers, request.params.id) ?? noSuchBooking(reply));

  app.post<{ Params: { id: string } }>('/bookings/:id/cancel', {
    schema: { querystring: NO_FIELDS, params: bookingId, body: { type: 'null' }, response: { 200: booking } }, preHandler: refuseWhenBusy(buyers),
  }, async (request, reply) => await cancelBooking(buyers, request.params.id) ?? noSuchBooking(reply));
}

function noSuchBooking(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({ error: 'no_such_booking', message: 'There is no booking with this id.' });
}
