import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig, readSetupConfig, readWorkerConfig } from '../src/config.ts';

const DATABASE_URL = 'postgres://user:secret-password@db/booking';
const PAYMENT_SECRET = 'at-least-16-characters';

test('config has safe defaults', () => {
  assert.deepEqual(readConfig({ DATABASE_URL, PAYMENT_SECRET }), {
    databaseUrl: DATABASE_URL, host: '127.0.0.1', port: 3000, logLevel: 'info', holdSeconds: 300, paymentSecret: PAYMENT_SECRET,
  });
});

test('config refuses to start without a database address', () => {
  assert.throws(() => readConfig({}), /DATABASE_URL/);
});

test('config refuses a payment secret that is missing or short, and does not show it', () => {
  for (const short of [undefined, '', 'fifteen-letters']) {
    assert.throws(() => readConfig({ DATABASE_URL, PAYMENT_SECRET: short }),
      (error: Error) => error.message.includes('PAYMENT_SECRET') && !error.message.includes('fifteen-letters'));
  }
});

test('config refuses a port that is not a whole number from 1 to 65535', () => {
  for (const PORT of ['', 'abc', '0', '65536', '30.5', '3000x']) {
    assert.throws(() => readConfig({ DATABASE_URL, PAYMENT_SECRET, PORT }), /PORT/, `PORT "${PORT}"`);
  }
});

test('config refuses a time to pay that is not from a second to an hour', () => {
  assert.equal(readConfig({ DATABASE_URL, PAYMENT_SECRET, HOLD_SECONDS: '60' }).holdSeconds, 60);
  for (const HOLD_SECONDS of ['', '0', '-5', '1.5', '3601', '5 minutes']) {
    assert.throws(() => readConfig({ DATABASE_URL, PAYMENT_SECRET, HOLD_SECONDS }), /HOLD_SECONDS/, `HOLD_SECONDS "${HOLD_SECONDS}"`);
  }
});

test('setup needs the owner\'s address and the password of the server\'s user', () => {
  const good = { OWNER_DATABASE_URL: DATABASE_URL, APP_DATABASE_PASSWORD: 'app' };
  assert.deepEqual(readSetupConfig(good), { ownerDatabaseUrl: DATABASE_URL, appPassword: 'app', demoData: false });
  assert.equal(readSetupConfig({ ...good, DEMO_DATA: 'yes' }).demoData, true);
  // PostgreSQL would take an empty password as "no password".
  for (const APP_DATABASE_PASSWORD of [undefined, '']) {
    assert.throws(() => readSetupConfig({ ...good, APP_DATABASE_PASSWORD }), /APP_DATABASE_PASSWORD/);
  }
  assert.throws(() => readSetupConfig({ ...good, OWNER_DATABASE_URL: undefined }), /OWNER_DATABASE_URL/);
});

test('the worker needs the http address of the outside world', () => {
  assert.deepEqual(readWorkerConfig({ DATABASE_URL, OUTSIDE_URL: 'http://outside:4000' }),
    { databaseUrl: DATABASE_URL, outsideUrl: 'http://outside:4000' });
  for (const OUTSIDE_URL of [undefined, '', 'outside:4000', 'file:///etc/passwd', 'not an address']) {
    assert.throws(() => readWorkerConfig({ DATABASE_URL, OUTSIDE_URL }), /OUTSIDE_URL/, OUTSIDE_URL);
  }
});

test('an error about a database address does not show the address, which holds a password', () => {
  const wrong = 'mysql://user:secret-password@db/booking';
  for (const read of [
    () => readConfig({ DATABASE_URL: wrong }),
    () => readSetupConfig({ OWNER_DATABASE_URL: wrong, APP_DATABASE_PASSWORD: 'app' }),
  ]) {
    assert.throws(read, (error: Error) => /DATABASE_URL/.test(error.message) && !error.message.includes('secret-password'));
  }
});
