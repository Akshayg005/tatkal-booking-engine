// Claim: the log shows what happened, holds no personal data, and cannot be flooded by one client.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { test, type TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../../src/app.ts';
import { createPool } from '../../src/db.ts';
import { NO_FIELDS } from '../../src/route-rules.ts';
import { DATABASE_URL, OWNER_DATABASE_URL, PAYMENT_SECRET, allFrom, sendPayment } from '../helpers.ts';
import { portOf, until } from './support.ts';

const schema = { querystring: NO_FIELDS, response: { 200: NO_FIELDS } };

function appWithLog(t: TestContext, databaseUrl = DATABASE_URL): { app: FastifyInstance; pool: Pool; lines: string[] } {
  const lines: string[] = [];
  const stream = { write: (line: string) => { lines.push(line); } };
  const pool = createPool(databaseUrl);
  const app = buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools: allFrom(pool), logger: { level: 'info', stream } });
  t.after(() => app.close());
  return { app, pool, lines };
}

/** Sends raw bytes to a listening app, over a connection the test can break. */
async function connectAndSend(t: TestContext, app: FastifyInstance, bytes: string): Promise<net.Socket> {
  await app.listen({ host: '127.0.0.1', port: 0 });
  const client = net.connect(portOf(app.server), '127.0.0.1');
  t.after(() => client.destroy());
  client.on('error', () => undefined);
  client.resume();
  await once(client, 'connect');
  client.write(bytes);
  return client;
}

test('a very long address takes little room in the log, but the client is still named', async (t) => {
  const { app, lines } = appWithLog(t);
  await app.inject({ method: 'GET', url: `/${'a'.repeat(15_000)}` });
  const log = lines.join('');
  assert.match(log, /"url":"\/aaa/);
  assert.match(log, /"remoteAddress":"127\.0\.0\.1"/);
  assert.ok(log.length < 2000, `one request wrote ${log.length} characters`);
});

test('the query string is not logged', async (t) => {
  const { app, lines } = appWithLog(t);
  for (const url of ['/health?token=SECRETQ', '/%zz?token=SECRETQ', '/nope?token=SECRETQ']) {
    await app.inject({ method: 'GET', url });
  }
  assert.match(lines.join(''), /"url":"\/health"/);
  assert.doesNotMatch(lines.join(''), /SECRETQ/);
});

test('a booking id is not logged, because it is enough to cancel the booking', async (t) => {
  const { app, lines } = appWithLog(t);
  const id = '019b4d5e-0000-7000-8000-000000000000';
  await app.inject({ method: 'GET', url: `/bookings/${id}` });
  await app.inject({ method: 'POST', url: `/bookings/${id}/cancel` });
  assert.match(lines.join(''), /"url":"\/bookings\/:id\/cancel"/);
  // Addresses that do not exist, such as a cancellation with a spelling mistake.
  for (const url of [`/${id}`, `/bookings;${id}`, `/bookings/${id}/cancle`, `/bookings%2F${id}`, `/bookings/${id}/%zz`]) await app.inject({ method: 'GET', url });
  assert.match(lines.join(''), /"url":"\/bookings"/);
  assert.doesNotMatch(lines.join(''), new RegExp(id));
});

test('payment messages are logged without the booking id or a signature, and a payment number that was used twice is named', async (t) => {
  const { app, lines } = appWithLog(t);
  const [bookingId, other, paymentId] = [randomUUID(), randomUUID(), `pay_${randomUUID()}`];
  await sendPayment(app, { paymentId, bookingId, amountPaise: 1 });
  assert.doesNotMatch(lines.join(''), new RegExp(paymentId));
  await sendPayment(app, { paymentId, bookingId: other, amountPaise: 2 });
  await sendPayment(app, { paymentId, bookingId, amountPaise: 1 }, { secret: 'somebody-elses-secret' });
  const log = lines.join('');
  // Enough to find both bookings, but not enough to cancel them.
  const twice = JSON.parse(lines.find((line) => line.includes('"level":50')) ?? '{}') as object;
  assert.partialDeepStrictEqual(twice, {
    paymentId, stored: { bookingStartsWith: bookingId.slice(0, 18), amountPaise: 1 }, refused: { bookingStartsWith: other.slice(0, 18), amountPaise: 2 },
  });
  assert.match(log, /wrong signature/);
  assert.doesNotMatch(log, new RegExp(`${bookingId}|${other}|v1=`));
});

test('PostgreSQL leaves the text and the details of failed queries out of its own log', async (t) => {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const { rows } = await pool.query(
    "SELECT current_setting('log_min_error_statement') AS statement, current_setting('log_error_verbosity') AS details");
  assert.deepEqual(rows, [{ statement: 'panic', details: 'terse' }]);
});

test('a database error is logged without the values it is about', async (t) => {
  // Real errors, because PostgreSQL repeats values in more places than one would guess.
  const queries: Record<string, { sql: string; useful: string[] }> = {
    'in the detail': {
      sql: `CREATE TEMP TABLE passengers (phone text CONSTRAINT passengers_phone_key PRIMARY KEY);
        INSERT INTO passengers VALUES ('PHONE-VALUE'), ('PHONE-VALUE')`,
      useful: ['"code":"23505"', '"constraint":"passengers_phone_key"', '"table":"passengers"'],
    },
    'in the message': { sql: "SELECT 'PHONE-VALUE'::integer", useful: ['"code":"22P02"'] },
    'in a message made to look like a stack': { sql: "SELECT E'x\\n    at PHONE-VALUE'::integer", useful: ['"code":"22P02"'] },
  };
  for (const [name, { sql, useful }] of Object.entries(queries)) {
    const { app, pool, lines } = appWithLog(t, OWNER_DATABASE_URL); // The server's own user cannot create tables.
    app.get('/fail', { schema }, async () => {
      await pool.query(sql);
      return {};
    });
    await app.inject({ method: 'GET', url: '/fail' });
    const log = lines.join('');
    for (const part of [...useful, 'logs.test.ts']) assert.ok(log.includes(part), `${name}: the log should show ${part}\n${log}`);
    assert.doesNotMatch(log, /PHONE-VALUE/, name);
  }
});

test('a very long error message takes little room in the log', async (t) => {
  const { app, lines } = appWithLog(t);
  app.get('/fail', { schema }, () => { throw new Error('x'.repeat(100_000)); });
  await app.inject({ method: 'GET', url: '/fail' });
  assert.match(lines.join(''), /"message":"xxx/);
  assert.ok(lines.join('').length < 8000, `one error wrote ${lines.join('').length} characters`);
});

test('something thrown that is not an error is logged without its other fields', async (t) => {
  const { app, lines } = appWithLog(t);
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- Throwing a plain object is the attack.
  app.get('/fail', { schema }, () => { throw { message: 'refused', phone: 'PHONE-VALUE' }; });
  await app.inject({ method: 'GET', url: '/fail' });
  assert.match(lines.join(''), /request failed/);
  assert.doesNotMatch(lines.join(''), /PHONE-VALUE/);
});

test('a client that hangs up halfway is not logged as our failure', async (t) => {
  const { app, lines } = appWithLog(t);
  app.post('/try', { schema: { ...schema, body: NO_FIELDS } }, () => ({}));
  const client = await connectAndSend(
    t, app, 'POST /try HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{',
  );
  await until('the request to arrive', () => lines.join('').includes('incoming request'));
  client.destroy();
  await until('the hang-up to be logged', () => /client went away|request failed/.test(lines.join('')));
  assert.doesNotMatch(lines.join(''), /"level":50/);
});

test('a broken connection inside our own code is still logged as our failure', async (t) => {
  const { app, lines } = appWithLog(t);
  app.get('/fail', { schema }, () => { throw Object.assign(new Error('aborted'), { code: 'ECONNRESET' }); });
  assert.equal((await app.inject({ method: 'GET', url: '/fail' })).statusCode, 500);
  assert.match(lines.join(''), /"level":50.*request failed/);
});

test('an unreadable request is logged with the address it came from', async (t) => {
  const { app, lines } = appWithLog(t);
  await connectAndSend(t, app, 'this is not http\r\n\r\n');
  await until('the refusal to be logged', () => lines.join('').includes('unreadable request refused'));
  assert.match(lines.find((line) => line.includes('unreadable')) ?? '', /"remoteAddress":"127\.0\.0\.1"/);
});
