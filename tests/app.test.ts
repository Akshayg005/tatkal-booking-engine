import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { createPool } from '../src/db.ts';
import { signMessage } from '../src/payment-signature.ts';
import { NO_FIELDS } from '../src/route-rules.ts';
import { DATABASE_URL, PAYMENT_SECRET, allFrom, appForTest, withNewKey } from './helpers.ts';

const answer = {
  querystring: NO_FIELDS,
  response: { 200: { type: 'object', additionalProperties: false, properties: { berth: { type: 'integer' } } } },
};
const holdBody = {
  type: 'object',
  required: ['berth'],
  additionalProperties: false,
  properties: { berth: { type: 'integer' } },
};

test('a body with the wrong type is rejected, not converted', async (t) => {
  const app = appForTest(t);
  app.post('/try', { schema: { body: holdBody, ...answer } }, (request) => request.body);

  const good = await app.inject({ method: 'POST', url: '/try', payload: { berth: 42 } });
  assert.equal(good.statusCode, 200);
  for (const berth of ['42', null, true, [42]]) {
    const bad = await app.inject({ method: 'POST', url: '/try', payload: { berth } });
    assert.equal(bad.statusCode, 400, `berth ${JSON.stringify(berth)} should be rejected`);
  }
});

test('an unknown body field is rejected, not silently dropped', async (t) => {
  const app = appForTest(t);
  app.post('/try', { schema: { body: holdBody, ...answer } }, (request) => request.body);
  const response = await app.inject({ method: 'POST', url: '/try', payload: { berth: 42, price: 0 } });
  assert.equal(response.statusCode, 400);
});

test('the server answers only under its own names, so a web page on another name cannot read or change anything', async (t) => {
  const app = appForTest(t);
  let reached = 0;
  app.post('/try', { schema: { body: holdBody, ...answer } }, (request) => { reached += 1; return request.body; });
  const send = (host: string) => app.inject({ method: 'POST', url: '/try', payload: { berth: 42 }, headers: { host } });
  for (const host of ['localhost', 'LOCALHOST:3000', '127.0.0.1:3000', '[::1]:3000']) assert.equal((await send(host)).statusCode, 200, host);
  for (const host of ['evil.example', 'evil.example:3000', 'localhost.evil.example', '127.0.0.1.evil.example', '127.0.0.1:3000.evil.example']) {
    const refused = await send(host);
    assert.equal(refused.statusCode, 400, host);
    assert.equal(refused.json<{ error: string }>().error, 'bad_request');
  }
  assert.equal(reached, 4);
  assert.equal((await app.inject({ method: 'GET', url: '/nowhere', headers: { host: 'evil.example' } })).statusCode, 400);
});

test('a route that does not declare what it expects cannot be added', (t) => {
  const app = appForTest(t);
  const handler = () => ({});
  assert.throws(() => app.get('/no-schema', handler), /GET \/no-schema must declare its response; must declare its querystring/);
  assert.throws(() => app.post('/no-body', { schema: answer }, handler), /no-body must declare its body$/);
  assert.throws(() => app.get('/berths/:id', { schema: answer }, handler), /:id must declare its params$/);
});

test('a route sees only the headers that it declares, and checks them', async (t) => {
  const app = appForTest(t);
  const seen: unknown[] = [];
  const look = (request: { headers: object }) => {
    seen.push(request.headers);
    return {};
  };
  const headers = { type: 'object', required: ['x-key'], properties: { 'x-key': { type: 'string', maxLength: 3 } } };
  app.get('/none', { schema: answer }, look);
  app.get('/one', { schema: { headers, ...answer } }, look);
  const send = (url: string, key: object) => app.inject({ method: 'GET', url, headers: { ...key, 'x-other': 'surprise' } });
  assert.equal((await send('/none', {})).statusCode, 200);
  assert.equal((await send('/one', { 'x-key': 'abc' })).statusCode, 200);
  assert.equal((await send('/one', {})).statusCode, 400);
  assert.equal((await send('/one', { 'x-key': 'long' })).statusCode, 400);
  assert.deepEqual(seen, [{}, { 'x-key': 'abc' }]);
});

test('a route can still answer that there is nothing at its address', async (t) => {
  const app = appForTest(t);
  app.get('/gone', { schema: answer }, (_request, reply) => { reply.callNotFound(); }); // Runs the hook for headers a second time.
  assert.equal((await app.inject({ method: 'GET', url: '/gone' })).statusCode, 404);
});

test('a header schema that leaves something open cannot be added', (t) => {
  const app = appForTest(t);
  const text = { type: 'string' };
  for (const headers of [
    {}, { type: 'object' }, { type: 'object', properties: { 'x-key': {} } }, { type: 'object', properties: { 'X-Key': text } },
    { type: 'object', properties: { 'x-key': text }, patternProperties: { '^x-': text } },
    { type: 'object', properties: { 'x-key': text }, additionalProperties: false }, // Would refuse every client.
  ]) {
    assert.throws(() => app.get('/open', { schema: { headers, ...answer } }, () => ({})), /headers/, JSON.stringify(headers));
  }
});

test('an internal error is hidden from the client', async (t) => {
  const app = appForTest(t);
  app.get('/boom', { schema: answer }, () => {
    throw new Error('password=hunter2');
  });
  const response = await app.inject({ method: 'GET', url: '/boom' });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), { error: 'internal_error', message: 'Something went wrong on our side. If you send the request again, keep its idempotency-key.' });
});

test('an unknown address answers 404 in the same shape as other errors', async (t) => {
  const response = await appForTest(t).inject({ method: 'GET', url: '/nope' });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), { error: 'not_found', message: 'There is nothing at this address.' });
});

test('a request problem keeps its own status, such as 413 for a body that is too big', async (t) => {
  const app = appForTest(t);
  app.post('/try', { schema: { ...answer, body: holdBody } }, () => ({}));
  const response = await app.inject({ method: 'POST', url: '/try', payload: { berth: 1, note: 'x'.repeat(5_000) } });
  assert.equal(response.statusCode, 413);
});

test('SEC-027: the real routes refuse a body of more than 4 KB, signed or not, and the largest valid ones still fit', async (t) => {
  const app = appForTest(t);
  // JSON may write every character as six, and an emoji as twelve.
  const sixfold = (character: string) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0');
  const escaped = (value: object) => JSON.stringify(value).replace(/"([^"]*)"/g, (_, text: string) => '"' + text.split('').map(sixfold).join('') + '"');
  const booking = { train: '99999', date: '2030-01-01', class: 'SL', from: 'ABCDE', to: 'FGHIJ', passengerName: 'A' + '𝒜'.repeat(99) };
  const payment = { type: 'payment.succeeded', paymentId: 'x'.repeat(64), bookingId: randomUUID(), amountPaise: 2 ** 31 - 1 };
  const post = (url: string, payload: string) => app.inject({
    method: 'POST', url, payload, headers: { ...withNewKey(), 'content-type': 'application/json', 'payment-signature': signMessage('payment', PAYMENT_SECRET, payload) },
  });
  const largest = { '/bookings': escaped(booking), '/payments/messages': escaped({ ...payment, paymentId: randomUUID() + 'x'.repeat(28) }) };
  assert.ok(largest['/bookings'].length > 1_500);
  assert.equal((await post('/bookings', largest['/bookings'])).json<{ error: string }>().error, 'no_such_train'); // So it was read.
  assert.equal((await post('/payments/messages', largest['/payments/messages'])).statusCode, 200);
  for (const [url, payload] of Object.entries(largest)) assert.equal((await post(url, payload + ' '.repeat(4_097 - payload.length))).statusCode, 413, url);
});

test('a route can declare that it takes no body', async (t) => {
  const app = appForTest(t);
  app.delete('/try', { schema: { ...answer, body: { type: 'null' } } }, () => ({}));
  assert.equal((await app.inject({ method: 'DELETE', url: '/try' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: '/try', payload: { berth: 1 } })).statusCode, 400);
});

test('an address that cannot be read is refused in the same shape as other errors', async (t) => {
  const response = await appForTest(t).inject({ method: 'GET', url: '/%zz' });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(response.json(), { error: 'bad_request', message: 'The address is not valid.' });
});

test('closing the app closes its database connections', async () => {
  const pool = createPool(DATABASE_URL);
  await buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools: allFrom(pool), logger: false }).close();
  assert.equal(pool.ended, true);
});
