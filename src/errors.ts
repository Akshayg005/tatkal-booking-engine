import type { Socket } from 'node:net';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Busy, isTooSlow } from './db.ts';
import { TICKET } from './waiting-room.ts';

const INTERNAL_ERROR = JSON.stringify({
  error: 'internal_error', message: 'Something went wrong on our side. If you send the request again, keep its idempotency-key.',
});

/** The request does not come from the payment provider. It may be told nothing more. */
export class WrongSignature extends Error {}

/** Makes every error answer look the same, and keeps the details of our own failures in the log. */
export function addErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (isBadRequest(error)) {
      request.log.info({ code: error.code, reason: error.message }, 'request rejected');
      return reply.code(error.statusCode ?? 400).send({ error: 'bad_request', message: error.message });
    }
    if (error instanceof WrongSignature) {
      request.log.warn('payment message with a wrong signature');
      return reply.code(401).send({ error: 'wrong_signature', message: 'The signature is missing, wrong or too old.' });
    }
    if (error instanceof Busy || isTooSlow(error)) { // Nothing was done, so the request can be sent again.
      if (error instanceof Busy) request.log.info('too busy');
      // One line for each refusal, as above, so a rush writes no more than before. But a statement that is always too slow must stand out (SEC-051).
      else request.log.warn({ code: (error as { code: string }).code, url: request.routeOptions.url }, 'a statement took longer than its limit');
      const ticket = reply.ticketIfBusy?.();
      if (ticket !== undefined) reply.header(TICKET, ticket); // If it was their turn, its minute starts anew, because it was not their fault.
      return reply.code(503).header('retry-after', '1').send({ error: 'busy', message: 'Too many requests at the moment. Please send the same request again in a second, with the same key, and with the newest queue-ticket if you have one.' });
    }
    // The connection broke while we were reading the request, so there is nobody left to answer.
    if (error instanceof Error && error === request.raw.errored) {
      request.log.info('client went away');
      reply.hijack();
      return;
    }
    request.log.error({ err: error }, 'request failed');
    sendInternalError(reply);
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: 'not_found', message: 'There is nothing at this address.' }));

  // Requests too broken for Fastify or Node to hand to us. They are refused already, so only log them.
  // First in line, because Fastify's own listener closes the connection and the client's address is lost.
  app.server.prependListener('clientError', (error: NodeJS.ErrnoException, socket: Socket) =>
    app.log.info({ code: error.code, remoteAddress: socket.remoteAddress }, 'unreadable request refused'));
}

/** Lets one area of routes write something down about a request that is refused as bad. The answer stays the same as everywhere. */
export function noticeBadRequests(area: FastifyInstance, notice: (request: FastifyRequest) => void): void {
  area.setErrorHandler((error, request) => {
    if (isBadRequest(error)) notice(request);
    throw error; // Fastify hands it to the handler above.
  });
}

/**
 * True only for errors in which Fastify itself says the request is bad. An error from any other library
 * is our failure, even if it carries a 4xx status, such as a payment provider refusing our key.
 */
function isBadRequest(error: unknown): error is FastifyError {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('FST_ERR_')
    && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500;
}

/** Writes the answer directly, because going through a route's hooks or schema again could fail again. */
function sendInternalError(reply: FastifyReply): void {
  reply.hijack();
  if (reply.raw.headersSent) {
    reply.raw.destroy();
    return;
  }
  const ticket = reply.getHeader(TICKET); // The only header worth keeping: without it, a repeat would start again at the end of the line (0022).
  reply.raw.writeHead(500, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(INTERNAL_ERROR),
    connection: 'close',
    ...(typeof ticket === 'string' && { [TICKET]: ticket }),
  });
  reply.raw.end(INTERNAL_ERROR);
}
