import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { NO_FIELDS } from '../route-rules.ts';

const answer = {
  type: 'object',
  required: ['status', 'database'],
  properties: { status: { type: 'string' }, database: { type: 'string' } },
};

/** Says ok only if the database has just answered a query. */
export function addHealthRoute(app: FastifyInstance, pool: Pool): void {
  app.get('/health', {
    schema: { querystring: NO_FIELDS, response: { 200: answer, 503: answer } },
  }, async (request, reply) => {
    try {
      await pool.query('SELECT 1');
      return { status: 'ok', database: 'up' };
    } catch (error) {
      request.log.error(error, 'health check: the database did not answer');
      return reply.code(503).send({ status: 'unavailable', database: 'down' });
    }
  });
}
