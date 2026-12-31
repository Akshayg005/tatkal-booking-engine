import fastify, {
  type FastifyInstance, type FastifyLoggerOptions, type FastifyReply, type FastifyRequest,
} from 'fastify';
import { isAllowedHost, readAllowedHosts } from './allowed-hosts.ts';
import { surviveLostConnections, type Pools } from './db.ts';
import { addErrorHandling } from './errors.ts';
import { logSerializers } from './logging.ts';
import { declareErrorAnswer, hideUndeclaredHeaders, refuseUncheckedAnswers, requireSchema } from './route-rules.ts';
import { addBookingRoutes } from './routes/bookings.ts';
import { addHealthRoute } from './routes/health.ts';
import { addPaymentRoutes } from './routes/payments.ts';
import { openWaitingRoom, type QueueOptions } from './waiting-room.ts';

interface AppOptions {
  pools: Pools; // Must be unused so far. The app closes them when the app closes.
  logger: false | Pick<FastifyLoggerOptions, 'level' | 'stream'>;
  holdSeconds?: number;
  paymentSecret: string; // Shared with the payment provider.
  queue: QueueOptions | false; // The waiting room in front of new bookings (0022), with the memory for "sold out" (0023). Only tests of something else do without it.
  allowedHosts?: string[]; // The names under which the server answers. Normally only those of this machine.
}

export function buildApp({ pools, logger, holdSeconds, paymentSecret, queue, allowedHosts = readAllowedHosts({}) }: AppOptions): FastifyInstance {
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
  const all = new Set(Object.values(pools) as Pools[keyof Pools][]);
  for (const pool of all) surviveLostConnections(pool, (reason) => app.log.error({ reason }, 'lost a database connection'));
  closeCleanly(app, () => Promise.all([...all].map((pool) => pool.end())));
  addHealthRoute(app, pools.health);
  addBookingRoutes(app, pools, { holdSeconds, door: queue && openWaitingRoom(app, pools, queue) });
  addPaymentRoutes(app, pools.payments, paymentSecret);
  return app;
}

/** On close: finish the requests in progress, drop clients that hold us up, then close the pools. */
function closeCleanly(app: FastifyInstance, closePools: () => Promise<unknown>): void {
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
  app.addHook('onClose', async () => { await closePools(); });
}
