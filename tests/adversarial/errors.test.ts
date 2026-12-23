// Claim: no response ever shows an internal error message.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RouteHandlerMethod, RouteShorthandOptions } from 'fastify';
import { NO_FIELDS } from '../../src/route-rules.ts';
import { appForTest } from '../helpers.ts';

const SECRET = 'password=hunter2';
const hidden = { error: 'internal_error', message: 'Something went wrong on our side.' };
const ok = { type: 'object', additionalProperties: false, properties: { berth: { type: 'integer' } } };
const secretError = (extra: object = {}) => Object.assign(new Error(SECRET), extra);

/* eslint-disable @typescript-eslint/only-throw-error, @typescript-eslint/prefer-promise-reject-errors --
   Throwing things that are not errors is the attack. */
const failures: Record<string, RouteHandlerMethod> = {
  'a thrown string': () => { throw SECRET; },
  'a thrown null': () => { throw null; },
  'a thrown undefined': () => { throw undefined; },
  'a rejected string': () => Promise.reject(SECRET),
  'a rejected null': () => Promise.reject(null),
  'a rejected undefined': () => Promise.reject(undefined),
  'a plain object with a 4xx status': () => Promise.reject({ statusCode: 400, message: SECRET }),
  'a rejected error': () => Promise.reject(secretError()),
  'a returned error': () => secretError(),
  'an error after reply.code(400)': (_request, reply) => {
    void reply.code(400);
    throw secretError();
  },
  'an error with a 503 status': () => { throw secretError({ statusCode: 503 }); },
  'an answer of the wrong type': () => ({ berth: SECRET }),
  'an answer that throws while being written': () => ({ get berth(): number { throw secretError(); } }),
};
/* eslint-enable */

test('no kind of failure inside a handler shows its message', async (t) => {
  const app = appForTest(t);
  const names = Object.keys(failures);
  names.forEach((name, i) => {
    const handler = failures[name];
    if (handler) app.get(`/fail-${i}`, { schema: { querystring: NO_FIELDS, response: { 200: ok } } }, handler);
  });
  for (const [i, name] of names.entries()) {
    const response = await app.inject({ method: 'GET', url: `/fail-${i}` });
    assert.equal(response.statusCode, 500, name);
    assert.deepEqual(response.json(), hidden, name);
  }
});

test('an error from a library that carries a 4xx status does not show its message', async (t) => {
  // For example, a payment client that reports the 401 it received from the payment company.
  const app = appForTest(t);
  app.get('/fail', { schema: { querystring: NO_FIELDS, response: { 200: ok } } }, () => { throw secretError({ statusCode: 401 }); });
  const response = await app.inject({ method: 'GET', url: '/fail' });
  assert.ok(!response.body.includes(SECRET), `${response.statusCode} ${response.body}`);
});

for (const hook of ['preSerialization', 'onSend'] as const) {
  test(`an error inside a ${hook} hook does not show its message`, async (t) => {
    const app = appForTest(t);
    const options: RouteShorthandOptions = {
      schema: { querystring: NO_FIELDS, response: { 200: ok } },
      [hook]: () => Promise.reject(secretError()),
    };
    app.get('/fail', options, () => ({ berth: 1 }));
    const response = await app.inject({ method: 'GET', url: '/fail' });
    assert.ok(!response.body.includes(SECRET), `${response.statusCode} ${response.body}`);
  });
}

test('a route that declares its own 500 answer still gets a safe error', async (t) => {
  const app = appForTest(t);
  const own = { required: ['code'], type: 'object', additionalProperties: false, properties: { code: { type: 'string' } } };
  app.get('/fail', { schema: { querystring: NO_FIELDS, response: { 200: ok, 500: own } } }, () => { throw secretError(); });
  const response = await app.inject({ method: 'GET', url: '/fail' });
  assert.doesNotMatch(response.body, /FST_ERR|serialize|hunter2/);
});
