import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig } from '../src/config.ts';

const DATABASE_URL = 'postgres://user:secret-password@db/booking';

test('config has safe defaults', () => {
  assert.deepEqual(readConfig({ DATABASE_URL }), {
    databaseUrl: DATABASE_URL, host: '127.0.0.1', port: 3000, logLevel: 'info',
  });
});

test('config refuses to start without a database address', () => {
  assert.throws(() => readConfig({}), /DATABASE_URL/);
});

test('config refuses a port that is not a whole number from 1 to 65535', () => {
  for (const PORT of ['', 'abc', '0', '65536', '30.5', '3000x']) {
    assert.throws(() => readConfig({ DATABASE_URL, PORT }), /PORT/, `PORT "${PORT}"`);
  }
});
