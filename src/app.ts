import fastify, {
  type FastifyInstance, type FastifyLoggerOptions, type FastifyReply, type FastifyRequest,
} from 'fastify';
import type { Pool } from 'pg';
import { addErrorHandling } from './errors.ts';
import { logSerializers } from './logging.ts';
import { declareErrorAnswer, hideUndeclaredHeaders, refuseUncheckedAnswers, requireSchema } from './route-rules.ts';
import { addBookingRoutes } from './routes/bookings.ts';
import { addHealthRoute } from './routes/health.ts';
import { addPaymentRoutes } from './routes/payments.ts';

interface AppOptions {
  pool: Pool; // Must be unused so far. The app closes it when the app closes.
  logger: false | Pick<FastifyLoggerOptions, 'level' | 'stream'>;
  holdSeconds?: number;
  paymentSecret: string; // Shared with the payment provider.
}

export function buildApp({ pool, logger, holdSeconds, paymentSecret }: AppOptions): FastifyInstance {
  const app = fastify({
    logger: logger && { ...logger, serializers: logSerializers },
    // Time to receive a whole request, and its headers. Node checks these once per interval.
    requestTimeout: 10_000,
    http: { headersTimeout: 5_000, connectionsCheckingInterval: 1_000 },
    // By default Fastify turns the text "42" into the number 42, and silently drops undeclared fields.
    // With these off, both are rejected: requireSchema makes sure every route forbids undeclared fields.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    frameworkErrors: (error, request: FastifyRequest, reply: FastifyReply) => {
      request.log.info({ code: error.code }, 'request rejected');
      void reply.code(400).send({ error: 'bad_request', message: 'The address is not valid.' });
    },
  });
  app.addHook('onRoute', requireSchema);
  app.addHook('onRoute', declareErrorAnswer);
  hideUndeclaredHeaders(app);
  refuseUncheckedAnswers(app);
  addErrorHandling(app);
  surviveLostConnections(app, pool);
  closeCleanly(app, pool);
  addHealthRoute(app, pool);
  addBookingRoutes(app, pool, holdSeconds);
  addPaymentRoutes(app, pool, paymentSecret);
  return app;
}

/** An "error" event that nobody listens to stops the whole process, so listen on every connection. */
function surviveLostConnections(app: FastifyInstance, pool: Pool): void {
  pool.on('connect', (client) => {
    client.on('error', (error) => app.log.error({ reason: error.message }, 'lost a database connection'));
  });
  // The pool repeats the error for idle connections. It is logged above.
  pool.on('error', () => undefined);
}

/** On close: finish the requests in progress, drop clients that hold us up, then close the pool. */
function closeCleanly(app: FastifyInstance, pool: Pool): void {
  let closing = false;
  app.addHook('preClose', (done) => {
    closing = true;
    setTimeout(() => app.server.closeAllConnections(), 5_000).unref();
    done();
  });
  // Otherwise a client may keep its finished connection open, and the server would wait for it.
  app.addHook('onSend', (_request, reply, payload, done) => {
    if (closing) reply.header('connection', 'close');
    done(null, payload);
  });
  app.addHook('onClose', () => pool.end());
}
