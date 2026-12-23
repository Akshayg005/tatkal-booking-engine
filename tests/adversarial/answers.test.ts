// Claim: a field that a route did not declare never reaches the client.
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { FastifyReply } from 'fastify';
import { NO_FIELDS } from '../../src/route-rules.ts';
import { appForTest } from '../helpers.ts';

const person = { type: 'object', additionalProperties: false, properties: { name: { type: 'string' } } };
const row = { name: 'Asha', aadhaar: 'SECRET-ID' };

test('an undeclared field is removed from a declared answer', async (t) => {
  const app = appForTest(t);
  app.get('/a', { schema: { querystring: NO_FIELDS, response: { 200: person } } }, () => row);
  assert.deepEqual((await app.inject({ method: 'GET', url: '/a' })).json(), { name: 'Asha' });
});

test('answering with an undeclared status is our failure, not a leak', async (t) => {
  for (const status of [201, 404, 409, 503]) {
    const app = appForTest(t);
    app.get('/a', { schema: { querystring: NO_FIELDS, response: { 200: person } } },
      (_request, reply: FastifyReply) => reply.code(status).send(row));
    const response = await app.inject({ method: 'GET', url: '/a' });
    assert.equal(response.statusCode, 500, `status ${status}`);
    assert.doesNotMatch(response.body, /SECRET-ID/, `status ${status}`);
  }
});

test('a route whose answer could carry undeclared fields cannot be added', (t) => {
  const loose: Record<string, object> = {
    'an empty schema': { 200: {} },
    'any extra field': { 200: { ...person, additionalProperties: true } },
    'extra fields not forbidden': { 200: { type: 'object', properties: person.properties } },
    'extra fields by pattern': { 200: { ...person, patternProperties: { '.*': { type: 'string' } } } },
    'a loose list': { 200: { type: 'array', items: {} } },
    'text that is written without escaping': { 200: { ...person, properties: { name: { type: 'string', format: 'unsafe' } } } },
    'a keyword we have not thought about': { 200: { ...person, anyOf: [{ type: 'object' }] } },
    'a loose second status': { 200: person, 409: {} },
  };
  for (const [name, response] of Object.entries(loose)) {
    assert.throws(() => appForTest(t).get('/a', { schema: { querystring: NO_FIELDS, response } }, () => row),
      /must forbid undeclared fields in its \w+ answer/, name);
  }
});

test('a route can declare that an answer has no body', async (t) => {
  const app = appForTest(t);
  app.get('/a', { schema: { querystring: NO_FIELDS, response: { 204: { type: 'null' } } } },
    (_request, reply: FastifyReply) => reply.code(204).send());
  assert.equal((await app.inject({ method: 'GET', url: '/a' })).statusCode, 204);
});

test('a route cannot bring its own checker, or its own way of writing answers or logs', (t) => {
  const schema = { querystring: NO_FIELDS, response: { 200: person } };
  assert.throws(() => appForTest(t).get('/a', { schema, validatorCompiler: () => () => true }, () => row), /must not use validatorCompiler/);
  assert.throws(() => appForTest(t).get('/a', { schema, serializerCompiler: () => () => '' }, () => row), /must not use serializerCompiler/);
  assert.throws(() => appForTest(t).get('/a', { schema, logSerializers: {} }, () => row), /must not use logSerializers/);
});

test('an answer that no schema can check is our failure, not a leak', async (t) => {
  const text = JSON.stringify(row);
  const ways: Record<string, () => unknown> = {
    text: () => text,
    'a buffer': () => Buffer.from(text),
    'a stream': () => Readable.from([text]),
    'a web response': () => new Response(text),
  };
  for (const [name, answer] of Object.entries(ways)) {
    const app = appForTest(t);
    app.get('/a', { schema: { querystring: NO_FIELDS, response: { 200: person } } }, answer);
    const response = await app.inject({ method: 'GET', url: '/a' });
    assert.equal(response.statusCode, 500, name);
    assert.doesNotMatch(response.body, /SECRET-ID/, name);
  }
});

test('a route cannot bring its own error answers or hide its failures', (t) => {
  const schema = { querystring: NO_FIELDS, response: { 200: person } };
  const add = (option: object) => () => appForTest(t).get('/a', { schema, ...option }, () => row);
  assert.throws(add({ errorHandler: () => ({}) }), /must not use errorHandler/);
  assert.throws(add({ schemaErrorFormatter: () => new Error() }), /must not use schemaErrorFormatter/);
  assert.throws(add({ logLevel: 'silent' }), /must not use logLevel/);
});

test('HEAD still works, although routes cannot have a hook of their own on the answer', async (t) => {
  const response = await appForTest(t).inject({ method: 'HEAD', url: '/health' });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, '');
});

test('fields matched by a pattern do not count as declared input', (t) => {
  const body = { ...person, patternProperties: { '.*': {} } };
  assert.throws(() => appForTest(t).post('/a',
    { schema: { querystring: NO_FIELDS, response: { 200: person }, body } }, () => row), /undeclared fields in its body/);
});
