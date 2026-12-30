// Claim: losing the database, or using up every connection, never crashes the server, and it recovers.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { buildApp } from '../../src/app.ts';
import { createPool } from '../../src/db.ts';
import { PAYMENT_SECRET, allFrom, appForTest } from '../helpers.ts';
import { openWire, until } from './support.ts';

test('health recovers after a long outage with many requests waiting', async (t) => {
  const wire = await openWire(t);
  const app = appForTest(t, wire.url);
  const health = async () => (await app.inject({ method: 'GET', url: '/health' })).statusCode;
  assert.equal(await health(), 200);

  wire.refuse(true);
  wire.cut();
  const during = await Promise.all(Array.from({ length: 50 }, health));
  assert.deepEqual(new Set(during), new Set([503]));

  wire.refuse(false);
  assert.equal(await health(), 200);
});

test('losing every connection while queries are running fails those requests only', async (t) => {
  const wire = await openWire(t);
  const app = appForTest(t, wire.url);
  const health = async () => (await app.inject({ method: 'GET', url: '/health' })).statusCode;
  assert.equal(await health(), 200);

  wire.freeze(true);
  const before = wire.queriesSeen();
  const running = Array.from({ length: 10 }, health);
  await until('a query to be running', () => wire.queriesSeen() > before);
  wire.cut();
  wire.freeze(false);
  assert.ok((await Promise.all(running)).includes(503));
  assert.equal(await health(), 200);
});

test('a database that goes silent is given up on in time, and health recovers', async (t) => {
  const wire = await openWire(t);
  const app = appForTest(t, wire.url);
  const health = async () => (await app.inject({ method: 'GET', url: '/health' })).statusCode;
  assert.equal(await health(), 200);

  wire.freeze(true);
  const start = Date.now();
  assert.equal(await health(), 503);
  assert.ok(Date.now() - start < 4000, `took ${Date.now() - start} ms`);
  wire.freeze(false);
  assert.equal(await health(), 200);
});

test('using up every connection answers 503 in time, and health recovers', async (t) => {
  const wire = await openWire(t);
  const pool = createPool(wire.url);
  const app = buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools: allFrom(pool), logger: false });
  t.after(() => app.close());
  const health = async () => (await app.inject({ method: 'GET', url: '/health' })).statusCode;

  const taken = await Promise.all(Array.from({ length: pool.options.max }, () => pool.connect()));
  try {
    const during = await Promise.all(Array.from({ length: 30 }, health));
    assert.deepEqual(new Set(during), new Set([503]));
  } finally {
    for (const client of taken) client.release();
  }
  assert.equal(await health(), 200);
});

test('losing the connection in the middle of a transaction does not crash the server', async (t) => {
  const wire = await openWire(t);
  const child = fork(new URL('./cut-transaction.ts', import.meta.url), {
    env: { ...process.env, DATABASE_URL: wire.url },
    execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  t.after(() => child.kill('SIGKILL'));
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const exited = once(child, 'exit');

  const [port] = await once(child, 'message') as [number];
  const inTransaction = once(child, 'message');
  const request = fetch(`http://127.0.0.1:${port}/transaction`).then((r) => r.status, () => 'connection lost');
  await inTransaction;
  wire.cut();

  // Either the request is answered with an error, or the process dies and takes the connection with it.
  const outcome = await request;
  if (outcome === 'connection lost') await exited;
  assert.equal(child.exitCode, null, `the server process died: ${/^Error: .*/m.exec(stderr)?.[0]}`);
  assert.equal(outcome, 500);
  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200);
});
