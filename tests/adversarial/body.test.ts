// Claim: a body with the wrong type or an unknown field is rejected, never converted or trimmed.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { NO_FIELDS } from '../../src/route-rules.ts';
import { appForTest } from '../helpers.ts';

const body = {
  type: 'object',
  required: ['berth'],
  additionalProperties: false,
  properties: {
    berth: { type: 'integer' },
    passenger: {
      type: 'object',
      required: ['age'],
      additionalProperties: false,
      properties: { age: { type: 'integer' } },
    },
    seats: { type: 'array', items: { type: 'integer' } },
  },
};

function strictApp(t: TestContext) {
  const app = appForTest(t);
  const received: unknown[] = [];
  app.post('/try', { schema: { querystring: NO_FIELDS, body, response: { 200: { type: 'object', properties: {} } } } }, (request) => {
    received.push(request.body);
    return {};
  });
  const send = (payload: string | undefined, type?: string) => app.inject({
    method: 'POST', url: '/try', payload, headers: type === undefined ? {} : { 'content-type': type },
  });
  return { send, received };
}

test('nested, array, non-object, prototype and empty bodies never reach the handler', async (t) => {
  const { send, received } = strictApp(t);
  for (const payload of [
    '{"berth":1,"passenger":{"age":"3"}}',
    '{"berth":1,"passenger":{"age":3,"price":0}}',
    '{"berth":1,"seats":["1"]}',
    '{"berth":1,"seats":[null]}',
    '{"berth":1,"seats":5}',
    '{"berth":1.5}',
    '{"berth":1e400}',
    '{"berth":1,"toString":1}',
    '{"berth":1,"__proto__":{"admin":true}}',
    '{"berth":1,"\\u005f_proto__":{"admin":true}}',
    '{"berth":1,"passenger":{"age":3,"__proto__":{"admin":true}}}',
    '{"berth":1,"constructor":{"prototype":{"admin":true}}}',
    '[{"berth":1}]', '[]', 'null', '42', '"text"', '', '{"berth":1}extra',
  ]) {
    const response = await send(payload, 'application/json');
    assert.equal(response.statusCode, 400, payload);
  }
  assert.equal((await send(undefined)).statusCode, 400, 'no body and no content type');
  assert.deepEqual(received, []);
});

test('a JSON body under another content type never reaches the handler', async (t) => {
  const { send, received } = strictApp(t);
  for (const type of ['text/plain', 'text/json', 'application/x-www-form-urlencoded', 'application/jsonx', undefined]) {
    const { statusCode } = await send('{"berth":1}', type);
    assert.ok(statusCode === 400 || statusCode === 415, `${type} answered ${statusCode}`);
  }
  assert.deepEqual(received, []);
});

test('42.0 and 1e2 are the whole numbers 42 and 100, as JSON defines them', async (t) => {
  const { send, received } = strictApp(t);
  await send('{"berth":42.0}', 'application/json');
  await send('{"berth":1e2}', 'application/json');
  assert.deepEqual(received, [{ berth: 42 }, { berth: 100 }]);
});

test('a whole number too big to hold exactly is rejected when the route sets a maximum', async (t) => {
  // JSON.parse rounds 9007199254740993 before any check sees it, so routes must set a maximum on numbers.
  const app = appForTest(t);
  const berth = { type: 'integer', maximum: Number.MAX_SAFE_INTEGER };
  const limited = { type: 'object', additionalProperties: false, properties: { berth } };
  const schema = { querystring: NO_FIELDS, body: limited, response: { 200: { type: 'object', properties: {} } } };
  app.post('/try', { schema }, () => ({}));
  const send = async (payload: string) => (await app.inject({
    method: 'POST', url: '/try', payload, headers: { 'content-type': 'application/json' },
  })).statusCode;
  assert.equal(await send('{"berth":9007199254740991}'), 200);
  assert.equal(await send('{"berth":9007199254740993}'), 400);
});

test('when a body names a field twice, the value that is checked is the value that is used', async (t) => {
  const { send, received } = strictApp(t);
  assert.equal((await send('{"berth":2,"berth":"not a number"}', 'application/json')).statusCode, 400);
  await send('{"berth":"not a number","berth":2}', 'application/json');
  assert.deepEqual(received, [{ berth: 2 }]);
});
