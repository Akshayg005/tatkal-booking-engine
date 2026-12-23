// Claim: the log shows what happened, holds no personal data, and cannot be flooded by one client.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { test, type TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.ts';
import { createPool } from '../../src/db.ts';
import { NO_FIELDS } from '../../src/route-rules.ts';
import { DATABASE_URL } from '../helpers.ts';
import { portOf, until } from './support.ts';

const schema = { querystring: NO_FIELDS, response: { 200: NO_FIELDS } };

function appWithLog(t: TestContext): { app: FastifyInstance; lines: string[] } {
  const lines: string[] = [];
  const stream = { write: (line: string) => { lines.push(line); } };
  const app = buildApp({ pool: createPool(DATABASE_URL), logger: { level: 'info', stream } });
  t.after(() => app.close());
  return { app, lines };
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

test('a database error is logged without the values it is about', async (t) => {
  const { app, lines } = appWithLog(t);
  app.get('/fail', { schema }, () => {
    throw Object.assign(new Error('duplicate key value violates unique constraint "passengers_phone_key"'), {
      code: '23505', constraint: 'passengers_phone_key', table: 'passengers',
      detail: 'Key (phone)=(PHONE-VALUE) already exists.', where: 'row PHONE-VALUE',
    });
  });
  await app.inject({ method: 'GET', url: '/fail' });
  const log = lines.join('');
  for (const useful of ['23505', 'passengers_phone_key', '"table":"passengers"', '"stack"']) {
    assert.ok(log.includes(useful), `the log should show ${useful}`);
  }
  assert.doesNotMatch(log, /PHONE-VALUE/);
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
    t, app, 'POST /try HTTP/1.1\r\nHost: a\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{',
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
