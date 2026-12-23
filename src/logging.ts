import type { FastifyRequest } from 'fastify';

const MAX_LOGGED_URL = 200;

/** What a log line may say about a request or an error. Anything not chosen here is left out. */
export const logSerializers = {
  // No query string, which may hold a token. The address is cut, or one client could flood the log with long ones.
  req: (request: FastifyRequest) => ({
    method: request.method,
    url: request.url.split('?', 1)[0]?.slice(0, MAX_LOGGED_URL),
    remoteAddress: request.ip,
  }),
  // PostgreSQL puts the values themselves, such as a phone number, in "detail" and "where".
  err: (error: unknown) => {
    if (!(error instanceof Error)) return { type: typeof error, message: 'not an Error', stack: '' };
    const { code, constraint, table } = error as { code?: unknown; constraint?: unknown; table?: unknown };
    return { type: error.name, message: error.message, stack: error.stack ?? '', code, constraint, table };
  },
};
