// Claim: a route cannot be added if it could skip the check of what it accepts or answers.
// Each route below has a strict schema, and also something that Fastify would use instead of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { NO_FIELDS } from '../../src/route-rules.ts';
import { appForTest } from '../helpers.ts';

const person = { type: 'object', additionalProperties: false, properties: { name: { type: 'string' } } };
const row = { name: 'Asha', aadhaar: 'SECRET-ID' };

/** The answer of the route, or nothing if the app refused to add it. */
async function answerOf(app: FastifyInstance, add: () => unknown): Promise<string> {
  try {
    add();
    await app.ready();
  } catch (error) {
    assert.match(String(error), /must/);
    return '';
  }
  return (await app.inject({ method: 'GET', url: '/a' })).body;
}

test('an answer schema per content type does not replace the strict one', async (t) => {
  const app = appForTest(t);
  const answer = { ...person, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } };
  const body = await answerOf(app, () => app.get('/a', { schema: { querystring: NO_FIELDS, response: { 200: answer } } }, () => row));
  assert.doesNotMatch(body, /SECRET-ID/);
});

test('a hook on the route cannot replace the checked answer', async (t) => {
  const app = appForTest(t);
  const body = await answerOf(app, () => app.get('/a', {
    schema: { querystring: NO_FIELDS, response: { 200: person } },
    onSend: (_request, _reply, _payload, done) => { done(null, JSON.stringify(row)); },
  }, () => row));
  assert.doesNotMatch(body, /SECRET-ID/);
});

test('a body schema per content type does not replace the strict one', async (t) => {
  const app = appForTest(t);
  const body = { ...person, content: { 'application/json': { schema: person } } };
  let seen: unknown;
  try {
    app.post('/a', { schema: { querystring: NO_FIELDS, response: { 200: person }, body } }, (request) => {
      seen = request.body;
      return {};
    });
  } catch (error) {
    assert.match(String(error), /must/);
    return;
  }
  await app.inject({ method: 'POST', url: '/a', payload: 'anything at all', headers: { 'content-type': 'text/plain' } });
  assert.equal(seen, undefined, 'an unchecked body reached the handler');
});
