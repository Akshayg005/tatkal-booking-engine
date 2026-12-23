import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { createPool } from '../src/db.ts';
import { NO_FIELDS } from '../src/route-rules.ts';
import { DATABASE_URL, appForTest } from './helpers.ts';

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

test('a route that does not declare what it expects cannot be added', (t) => {
  const app = appForTest(t);
  const handler = () => ({});
  assert.throws(() => app.get('/no-schema', handler), /GET \/no-schema must declare its response; must declare its querystring/);
  assert.throws(() => app.post('/no-body', { schema: answer }, handler), /no-body must declare its body$/);
  assert.throws(() => app.get('/berths/:id', { schema: answer }, handler), /:id must declare its params$/);
});

test('an internal error is hidden from the client', async (t) => {
  const app = appForTest(t);
  app.get('/boom', { schema: answer }, () => {
    throw new Error('password=hunter2');
  });
  const response = await app.inject({ method: 'GET', url: '/boom' });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), { error: 'internal_error', message: 'Something went wrong on our side.' });
});

test('an unknown address answers 404 in the same shape as other errors', async (t) => {
  const response = await appForTest(t).inject({ method: 'GET', url: '/nope' });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), { error: 'not_found', message: 'There is nothing at this address.' });
});

test('a request problem keeps its own status, such as 413 for a body that is too big', async (t) => {
  const app = appForTest(t);
  app.post('/try', { schema: { ...answer, body: holdBody } }, () => ({}));
  const response = await app.inject({ method: 'POST', url: '/try', payload: { berth: 1, note: 'x'.repeat(2_000_000) } });
  assert.equal(response.statusCode, 413);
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
  await buildApp({ pool, logger: false }).close();
  assert.equal(pool.ended, true);
});
