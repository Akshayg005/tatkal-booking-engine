// Claim: a route that does not declare its schema can never be added.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { NO_FIELDS } from '../../src/route-rules.ts';
import { appForTest } from '../helpers.ts';

const response = { 200: { type: 'object', additionalProperties: false, properties: { seen: { type: 'string' } } } };
const berth = { type: 'integer' };
const strictBody = { type: 'object', required: ['berth'], additionalProperties: false, properties: { berth } };
// Declares everything a GET route needs, so each test below breaks one rule only.
const base = { querystring: NO_FIELDS, response };
const handler = () => ({});

/** True if the app starts with the route. A refusal may come from the route call or from startup. */
async function accepts(app: FastifyInstance, add: (app: FastifyInstance) => unknown): Promise<boolean> {
  try {
    add(app);
    await app.ready();
    return true;
  } catch (error) {
    assert.match(String(error), /must/);
    return false;
  }
}

test('no other way of adding a route gets around the check', async (t) => {
  const ways: Record<string, (app: FastifyInstance) => unknown> = {
    'several methods, no schema': (app) => app.route({ method: ['GET', 'POST'], url: '/a', handler }),
    'several methods, no body': (app) => app.route({ method: ['GET', 'PUT'], url: '/a', schema: base, handler }),
    'every method': (app) => app.all('/a', { schema: base }, handler),
    'regex parameter': (app) => app.get('/a/:id(^\\d+$)', { schema: base }, handler),
    'plugin with a prefix': (app) => app.register(async (plugin) => {
      plugin.get('/a', handler);
      await Promise.resolve();
    }, { prefix: '/v1' }),
    'parameter hidden in a prefix': (app) => app.register(async (plugin) => {
      plugin.get('/', { schema: base }, handler);
      await Promise.resolve();
    }, { prefix: '/v1/:id' }),
  };
  for (const [name, add] of Object.entries(ways)) {
    assert.equal(await accepts(appForTest(t), add), false, name);
  }
});

test('a refused route stays unreachable even if the refusal is swallowed', async (t) => {
  const app = appForTest(t);
  assert.throws(() => app.post('/a', { schema: base }, handler));
  assert.equal((await app.inject({ method: 'POST', url: '/a', payload: {} })).statusCode, 404);
});

test('a DELETE route that receives a body must declare it', async (t) => {
  assert.equal(await accepts(appForTest(t), (app) => app.delete('/a', { schema: base }, handler)), false);
});

test('a wildcard address must declare its params', async (t) => {
  assert.equal(await accepts(appForTest(t), (app) => app.get('/a/*', { schema: base }, handler)), false);
});

test('an empty body schema does not count as declaring the body', async (t) => {
  assert.equal(await accepts(appForTest(t), (app) => app.post('/a', { schema: { ...base, body: {} } }, handler)), false);
});

/** Sends one bad body to a route that either was refused at startup or must reject the request. */
async function badBodyReachesHandler(
  app: FastifyInstance, options: object, payload: string, type: string,
): Promise<boolean> {
  let reached = false;
  const added = await accepts(app, () => app.post('/a', options, () => {
    reached = true;
    return {};
  }));
  if (added) await app.inject({ method: 'POST', url: '/a', payload, headers: { 'content-type': type } });
  return reached;
}

test('a body schema that forgets additionalProperties does not let unknown fields through', async (t) => {
  const body = { type: 'object', required: ['berth'], properties: { berth } };
  assert.equal(await badBodyReachesHandler(
    appForTest(t), { schema: { ...base, body } }, '{"berth":1,"price":0}', 'application/json',
  ), false);
});

test('a body schema per content type does not let other content types skip the check', async (t) => {
  const body = { content: { 'application/json': { schema: strictBody } } };
  assert.equal(await badBodyReachesHandler(
    appForTest(t), { schema: { ...base, body } }, 'anything at all', 'text/plain',
  ), false);
});

test('attachValidation does not let a bad body reach the handler', async (t) => {
  assert.equal(await badBodyReachesHandler(
    appForTest(t), { attachValidation: true, schema: { ...base, body: strictBody } }, '{"berth":"x"}', 'application/json',
  ), false);
});

test('a route that reads the query string must declare it', async (t) => {
  const app = appForTest(t);
  let seen: unknown;
  const added = await accepts(app, () => app.get('/a', { schema: { response } }, (request) => {
    seen = request.query;
    return {};
  }));
  if (added) await app.inject({ method: 'GET', url: '/a?class=SL&class=3A' });
  assert.equal(seen, undefined, 'an undeclared query string reached the handler');
});
