import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { book, cancelBooking, findBooking, findKeys, type BookingRefusal, type Journey, type NewBooking } from '../bookings.ts';
import { Busy, isCrowded, refuseWhenBusy, type Pools } from '../db.ts';
import { NO_FIELDS } from '../route-rules.ts';
import { lookForKeys, openSoldOut } from '../sold-out.ts';
import type { Door } from '../waiting-room.ts';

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
  door: Door | false; // The waiting room (0022), and the memory for "sold out" in front of it (0023).
}

type BookingRequest = { Body: NewBooking; Headers: { 'idempotency-key': string } };

export function addBookingRoutes(app: FastifyInstance, { sales, joining, buyers, memory }: Pools, { holdSeconds, door }: BookingOptions): void {
  const soldOut = door && openSoldOut(app, memory);
  const hasBooking = lookForKeys((keys) => findKeys(memory, keys));
  const working = new Working();
  app.post<BookingRequest>('/bookings', {
    schema: { querystring: NO_FIELDS, headers, body: newBooking, response: { 201: booking, 202: queued } },
  }, async (request, reply) => {
    const { body: wanted, headers: { 'idempotency-key': key } } = request;
    const refuse = (error: BookingRefusal) => reply.code(REFUSALS[error].status).send({ error, message: REFUSALS[error].message });
    return working.on(key.toLowerCase(), async (copies) => {
      if (soldOut) {
        door.keepTicket(request, reply);
        // Tells people at once that their journey was sold out a moment ago, before they take a number in the waiting room.
        if (!wanted.waitlist && soldOut.has(wanted) && await isNew(() => hasBooking(key.toLowerCase()), copies, request)) {
          door.leave(request);
          return refuse('sold_out');
        }
        if (!await door.takeTurn(request, reply)) return reply;
      }
      if (isCrowded(sales)) throw new Busy();
      const foundNothing = soldOut ? (journey: Journey, startedAt: number) => { soldOut.learn(wanted, { ...journey, train: wanted.train, class: wanted.class }, startedAt); } : undefined;
      const result = await book(sales, wanted, key, { holdSeconds, line: joining, foundNothing });
      return typeof result === 'string' ? refuse(result) : reply.code(201).send(result);
    });
  });

  app.get<{ Params: { id: string } }>('/bookings/:id', {
    schema: { querystring: NO_FIELDS, params: bookingId, response: { 200: booking } }, preHandler: refuseWhenBusy(buyers),
  }, async (request, reply) => await findBooking(buyers, request.params.id) ?? noSuchBooking(reply));

  app.post<{ Params: { id: string } }>('/bookings/:id/cancel', {
    schema: { querystring: NO_FIELDS, params: bookingId, body: { type: 'null' }, response: { 200: booking } }, preHandler: refuseWhenBusy(buyers),
  }, async (request, reply) => await cancelBooking(buyers, request.params.id) ?? noSuchBooking(reply));
}

/** How many copies of one request are here right now, and how many have come since the first of these. */
interface Copies { now: number; came: number }

/** The requests that the server is working on, by their key, from their arrival until their answer is ready (0023). */
class Working {
  readonly #requests = new Map<string, Copies>();

  async on<T>(key: string, work: (copies: Readonly<Copies>) => Promise<T>): Promise<T> {
    const copies = this.#requests.get(key) ?? { now: 0, came: 0 };
    this.#requests.set(key, copies);
    copies.now += 1;
    copies.came += 1;
    try {
      return await work(copies);
    } finally {
      copies.now -= 1;
      if (copies.now === 0) this.#requests.delete(key);
    }
  }
}

/** True if nobody has a booking with this key, or is just getting one. Everybody else must hear of it, and not "sold out" (I3). That is what the usual way does. */
async function isNew(hasBooking: () => Promise<boolean>, copies: Readonly<Copies>, { log }: FastifyRequest): Promise<boolean> {
  const { now, came } = copies;
  if (now > 1) return false;
  try {
    return !await hasBooking() && copies.came === came; // A copy that came meanwhile may have got its berth after our look.
  } catch (error) { // Without a sure answer, nobody may hear "sold out".
    if (!(error instanceof Busy)) log.error({ err: error }, 'cannot look for the key of a booking');
    throw new Busy();
  }
}

function noSuchBooking(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({ error: 'no_such_booking', message: 'There is no booking with this id.' });
}
