import fastify, {
  type FastifyInstance, type FastifyLoggerOptions, type FastifyReply, type FastifyRequest,
} from 'fastify';
import type { Pool } from 'pg';
import { isAllowedHost, readAllowedHosts } from './allowed-hosts.ts';
import { surviveLostConnections } from './db.ts';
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
  allowedHosts?: string[]; // The names under which the server answers. Normally only those of this machine.
}

export function buildApp({ pool, logger, holdSeconds, paymentSecret, allowedHosts = readAllowedHosts({}) }: AppOptions): FastifyInstance {
  const app = fastify({
    logger: logger && { ...logger, serializers: logSerializers },
    // Our longest valid request needs about half of this. An unfinished body stays in memory, so many slow senders could fill it.
    bodyLimit: 4_096,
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
  app.addHook('onRequest', (request, reply, next) => {
    if (isAllowedHost(allowedHosts, request.headers.host)) return next();
    request.log.info('request for another host refused');
    void reply.code(400).send({ error: 'bad_request', message: 'The server does not answer under this name.' });
  });
  surviveLostConnections(pool, (reason) => app.log.error({ reason }, 'lost a database connection'));
  closeCleanly(app, pool);
  addHealthRoute(app, pool);
  addBookingRoutes(app, pool, holdSeconds);
  addPaymentRoutes(app, pool, paymentSecret);
  return app;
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
