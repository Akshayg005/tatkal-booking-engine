import fastify, { type FastifyInstance, type FastifyServerOptions, type RouteOptions } from 'fastify';
import type { Pool } from 'pg';
import { addHealthRoute } from './routes/health.ts';

interface AppOptions {
  pool: Pool; // The app closes the pool when it closes.
  logger: FastifyServerOptions['logger'];
}

export function buildApp({ pool, logger }: AppOptions): FastifyInstance {
  const app = fastify({
    logger,
    requestTimeout: 10_000,
    // Fastify's defaults turn the text "42" into the number 42 and drop unknown fields. We reject both.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  // Without a listener, losing an idle connection would crash the whole server.
  pool.on('error', (error) => app.log.error(error, 'lost an idle database connection'));
  app.addHook('onClose', () => pool.end());
  app.addHook('onRoute', requireSchema);

  app.setErrorHandler((error, request, reply) => {
    const status = clientErrorStatus(error);
    if (status !== undefined && error instanceof Error) {
      request.log.info(error, 'request rejected');
      return reply.code(status).send({ error: 'bad_request', message: error.message });
    }
    request.log.error(error, 'request failed');
    return reply.code(500).send({ error: 'internal_error', message: 'Something went wrong on our side.' });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: 'not_found', message: 'There is nothing at this address.' }));

  addHealthRoute(app, pool);
  return app;
}

/** Refuses to add a route that does not declare what it expects and what it answers. */
function requireSchema(route: RouteOptions): void {
  const methods = [route.method].flat();
  const missing: string[] = [];
  if (!route.schema?.response) missing.push('response');
  if (!route.schema?.body && methods.some((m) => ['POST', 'PUT', 'PATCH'].includes(m))) missing.push('body');
  if (!route.schema?.params && route.url.includes(':')) missing.push('params');
  if (missing.length > 0) {
    throw new Error(`${methods.join()} ${route.url} must declare its schema for: ${missing.join(', ')}`);
  }
}

/** The 4xx status of an error caused by the request itself, or undefined for our own failures. */
function clientErrorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  const { statusCode } = error;
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500 ? statusCode : undefined;
}
