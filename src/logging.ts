import type { FastifyRequest } from 'fastify';
import { DatabaseError } from 'pg';

const MAX_URL = 20; // Cuts a booking id before the part that cannot be guessed.
const MAX_MESSAGE = 500;
const MAX_STACK = 4000;

/**
 * What a log line may say about a request or an error. Anything not chosen here is left out, and
 * everything has a maximum length, or one client could flood the log.
 */
export const logSerializers = {
  // A known address is logged as /bookings/:id, because until there is sign-in the id is enough to cancel the booking.
  // Of any other address only the first part is logged, because the rest may hold an id or a token as well.
  req: (request: FastifyRequest) => ({
    method: request.method,
    url: request.routeOptions.url ?? /^\/[^/?%]*/.exec(request.url)?.[0].slice(0, MAX_URL),
    remoteAddress: request.ip,
  }),
  err: (error: unknown) => {
    if (!(error instanceof Error)) return { type: typeof error, message: 'not an Error', stack: '' };
    const described = { type: error.name, stack: stackWithoutMessage(error) };
    if (error instanceof DatabaseError) {
      // PostgreSQL repeats values, such as a phone number, in its message, "detail" and "where".
      const { code, constraint, table } = error;
      return { ...described, message: 'PostgreSQL refused the query, see the code', code, constraint, table };
    }
    return { ...described, message: error.message.slice(0, MAX_MESSAGE), code: 'code' in error ? error.code : undefined };
  },
};

/** A stack starts with a copy of the message. This returns only the lines that say where it happened. */
function stackWithoutMessage({ message, stack = '' }: Error): string {
  const start = stack.indexOf(message);
  return start < 0 ? '' : stack.slice(start + message.length).trim().slice(0, MAX_STACK);
}
