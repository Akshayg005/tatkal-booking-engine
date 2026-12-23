import type { TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createPool } from '../src/db.ts';

export const DATABASE_URL = process.env.DATABASE_URL
  ?? 'postgres://booking:local-only@127.0.0.1:5432/booking';

// Nothing listens on port 1, so this behaves like a database that is switched off.
export const DEAD_DATABASE_URL = 'postgres://booking:secret-password@127.0.0.1:1/booking';

/** Builds the real app for one test, and closes it (and its pool) when the test ends. */
export function appForTest(t: TestContext, databaseUrl = DATABASE_URL): FastifyInstance {
  const app = buildApp({ pool: createPool(databaseUrl), logger: false });
  t.after(() => app.close());
  return app;
}
