import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';

const INTERNAL_ERROR = JSON.stringify({ error: 'internal_error', message: 'Something went wrong on our side.' });

/** Makes every error answer look the same, and keeps the details of our own failures in the log. */
export function addErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (isBadRequest(error)) {
      request.log.info({ code: error.code, reason: error.message }, 'request rejected');
      return reply.code(error.statusCode ?? 400).send({ error: 'bad_request', message: error.message });
    }
    request.log.error(error, 'request failed');
    sendInternalError(reply);
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: 'not_found', message: 'There is nothing at this address.' }));

  // Requests too broken for Fastify or Node to hand to us. They are refused already, so only log them.
  app.server.on('clientError', (error: NodeJS.ErrnoException) =>
    app.log.info({ code: error.code }, 'unreadable request refused'));
}

/**
 * True only for errors in which Fastify itself says the request is bad. An error from any other library
 * is our failure, even if it carries a 4xx status, such as a payment provider refusing our key.
 */
function isBadRequest(error: unknown): error is FastifyError {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    && (error.code === 'FST_ERR_VALIDATION' || error.code.startsWith('FST_ERR_CTP_'));
}

/** Writes the answer directly, because going through a route's hooks or schema again could fail again. */
function sendInternalError(reply: FastifyReply): void {
  reply.hijack();
  if (reply.raw.headersSent) {
    reply.raw.destroy();
    return;
  }
  reply.raw.writeHead(500, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(INTERNAL_ERROR),
    connection: 'close',
  });
  reply.raw.end(INTERNAL_ERROR);
}
