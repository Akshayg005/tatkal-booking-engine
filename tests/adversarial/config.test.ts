// Claim in src/config.ts: a bad setting stops the server before it takes requests.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig } from '../../src/config.ts';
import { DATABASE_URL } from '../helpers.ts';

test('an empty HOST does not open the server to every network', () => {
  // Node treats an empty host as "listen on every address".
  let host: string | undefined;
  try {
    ({ host } = readConfig({ DATABASE_URL, PAYMENT_SECRET: 'at-least-16-characters', QUEUE_SECRET: 'another-16-characters', HOST: '' }));
  } catch {
    return; // Refusing to start is a good answer too.
  }
  assert.equal(host, '127.0.0.1');
});

test('a DATABASE_URL that is not a database address stops the server', () => {
  assert.throws(() => readConfig({ DATABASE_URL: 'not a url' }), /DATABASE_URL/);
});
