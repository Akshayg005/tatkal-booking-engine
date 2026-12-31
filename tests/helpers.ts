import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createPool, createPools, keepOpen, type ImpatientPool, type Pools } from '../src/db.ts';
import { signMessage } from '../src/payment-signature.ts';
import type { Payment } from '../src/payments.ts';
import { DATABASE_SERVER } from './database-server.ts';

// The passwords in compose.yaml. Tests share the PostgreSQL server with the running app, but not its database.
export const PASSWORDS = { booking_app: 'local-only-app', booking_worker: 'local-only-worker' };
export const PAYMENT_SECRET = 'only-for-the-tests';
export const QUEUE_SECRET = 'only-for-the-tests-of-the-queue';
export const DATABASE_URL = appDatabase('booking_test');
export const OWNER_DATABASE_URL = withDatabase('booking_test');

/** The address that the server itself, or the worker, would use for a database on the test server. */
export function appDatabase(name: string, user: keyof typeof PASSWORDS = 'booking_app'): string {
  return `postgres://${user}:${PASSWORDS[user]}@${DATABASE_SERVER}/${name}`;
}

/** The owner's address of the same database. */
export function withDatabase(name: string): string {
  return `postgres://booking:local-only@${DATABASE_SERVER}/${name}`;
}

// Nothing listens on port 1, so this behaves like a database that is switched off.
export const DEAD_DATABASE_URL = 'postgres://booking:secret-password@127.0.0.1:1/booking';

/** The header that makes a request a new booking, and not a repeat of an earlier one. */
export const withNewKey = () => ({ 'idempotency-key': randomUUID() });

/** One pool for everything, for tests that need it in their own hands. */
export const allFrom = (pool: ImpatientPool): Pools => ({ sales: pool, joining: pool, buyers: pool, payments: pool, health: pool, memory: pool, queue: pool });

/**
 * Connections on which a sale waits for another one until PostgreSQL gives up after 2 seconds, and not only for 0.2 seconds. For tests in which several
 * buyers must wait at the same moment. On a slow machine, the first one would have given up before the last one arrives. The real limit is tested in pools.test.ts.
 */
export const patientPools = (databaseUrl = DATABASE_URL): Pools => allFrom(createPool(databaseUrl));

/**
 * Opens all connections of these pools, as the real server does before its first request. For tests that need several at the same moment: opening them
 * may take longer than a buyer waits, and whoever waits too long rightly hears "busy" (0024). Name only the pools that the test needs, because all tests
 * together share the 100 connections of one PostgreSQL.
 */
export async function openFirst(...pools: ImpatientPool[]): Promise<void> {
  await keepOpen({ ...pools } as unknown as Pools);
  while (pools.some((pool) => pool.idleCount < pool.options.max)) await sleep(5); // keepOpen() does not wait for those that take long.
}

/** Builds the real app for one test, and closes it (and its pools) when the test ends. */
export function appForTest(t: TestContext, databaseUrl = DATABASE_URL, pools = createPools(databaseUrl)): FastifyInstance {
  const app = buildApp({ queue: false, pools, logger: false, paymentSecret: PAYMENT_SECRET });
  t.after(() => app.close());
  return app;
}

/** What the payment provider sends. The change can make it a forged or a broken message. */
export function sendPayment(
  app: FastifyInstance, payment: { [Field in keyof Payment]: unknown }, change: { type?: string; secret?: string; seconds?: number; headers?: object; payload?: string } = {},
) {
  const { type = 'payment.succeeded', secret = PAYMENT_SECRET, seconds } = change;
  const body = JSON.stringify({ type, ...payment });
  return app.inject({
    method: 'POST', url: '/payments/messages', payload: change.payload ?? body,
    headers: { 'content-type': 'application/json', 'payment-signature': signMessage('payment', secret, body, seconds), ...change.headers },
  });
}
