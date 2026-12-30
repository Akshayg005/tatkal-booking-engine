import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { createPool } from '../src/db.ts';
import { DATABASE_URL, DEAD_DATABASE_URL, PAYMENT_SECRET, allFrom, appForTest } from './helpers.ts';

test('health answers ok when the database answers', async (t) => {
  const response = await appForTest(t).inject({ method: 'GET', url: '/health' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: 'ok', database: 'up' });
});

test('health answers 503 when the database is off, without leaking connection details', async (t) => {
  const response = await appForTest(t, DEAD_DATABASE_URL).inject({ method: 'GET', url: '/health' });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { status: 'unavailable', database: 'down' });
});

test('losing an idle database connection does not crash the server, and health recovers', async (t) => {
  const pool = createPool(DATABASE_URL);
  const app = buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools: allFrom(pool), logger: false });
  t.after(() => app.close());
  const { rows } = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');

  // A second pool plays the administrator who cuts the first pool's idle connection.
  const admin = createPool(DATABASE_URL);
  // Listening for "error" here would hide a missing listener in the app, so wait for "remove" instead.
  const lost = new Promise((resolve) => pool.once('remove', resolve));
  await admin.query('SELECT pg_terminate_backend($1)', [rows[0]?.pid]);
  await admin.end();
  await lost;

  const response = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(response.statusCode, 200);
});
