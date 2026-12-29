import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig, readSetupConfig, readWorkerConfig } from '../src/config.ts';

const DATABASE_URL = 'postgres://user:secret-password@db/booking';
const PAYMENT_SECRET = 'at-least-16-characters';

test('config has safe defaults', () => {
  assert.deepEqual(readConfig({ DATABASE_URL, PAYMENT_SECRET }), {
    databaseUrl: DATABASE_URL, host: '127.0.0.1', port: 3000, logLevel: 'info', holdSeconds: 300, paymentSecret: PAYMENT_SECRET,
    allowedHosts: ['127.0.0.1', 'localhost', '[::1]'],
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

test('config takes the names of the server, without ports', () => {
  assert.deepEqual(readConfig({ DATABASE_URL, PAYMENT_SECRET, ALLOWED_HOSTS: 'app, booking.example' }).allowedHosts, ['app', 'booking.example']);
  for (const ALLOWED_HOSTS of ['', 'app,', 'app:3000', 'http://app', '*', 'App']) {
    assert.throws(() => readConfig({ DATABASE_URL, PAYMENT_SECRET, ALLOWED_HOSTS }), /ALLOWED_HOSTS/, ALLOWED_HOSTS);
  }
});

test('config refuses a time to pay that is not from a second to an hour', () => {
  assert.equal(readConfig({ DATABASE_URL, PAYMENT_SECRET, HOLD_SECONDS: '60' }).holdSeconds, 60);
  for (const HOLD_SECONDS of ['', '0', '-5', '1.5', '3601', '5 minutes']) {
    assert.throws(() => readConfig({ DATABASE_URL, PAYMENT_SECRET, HOLD_SECONDS }), /HOLD_SECONDS/, `HOLD_SECONDS "${HOLD_SECONDS}"`);
  }
});

test('setup needs the owner\'s address and the passwords of the server and the worker, which must differ', () => {
  const good = { OWNER_DATABASE_URL: DATABASE_URL, APP_DATABASE_PASSWORD: 'app', WORKER_DATABASE_PASSWORD: 'worker' };
  assert.deepEqual(readSetupConfig(good), { ownerDatabaseUrl: DATABASE_URL, passwords: { booking_app: 'app', booking_worker: 'worker' }, demoData: false });
  assert.equal(readSetupConfig({ ...good, DEMO_DATA: 'yes' }).demoData, true);
  // PostgreSQL would take an empty password as "no password".
  for (const APP_DATABASE_PASSWORD of [undefined, '']) {
    assert.throws(() => readSetupConfig({ ...good, APP_DATABASE_PASSWORD }), /APP_DATABASE_PASSWORD/);
    assert.throws(() => readSetupConfig({ ...good, WORKER_DATABASE_PASSWORD: APP_DATABASE_PASSWORD }), /WORKER_DATABASE_PASSWORD/);
  }
  assert.throws(() => readSetupConfig({ ...good, WORKER_DATABASE_PASSWORD: 'app' }), /different passwords/);
  assert.throws(() => readSetupConfig({ ...good, OWNER_DATABASE_URL: undefined }), /OWNER_DATABASE_URL/);
});

test('the worker needs the http address of the outside world and a secret, and never repeats either', () => {
  const OUTSIDE_SECRET = 'at-least-16-characters';
  for (const [OUTSIDE_URL, url] of [
    ['http://outside:4000', 'http://outside:4000/'], ['https://pay.example/api', 'https://pay.example/api/'], ['http://outside/api/?', 'http://outside/api/'],
    ['http://127.0.0.1:4000', 'http://127.0.0.1:4000/'], ['http://[::1]:4000', 'http://[::1]:4000/'], ['http://localhost', 'http://localhost/'],
  ]) assert.deepEqual(readWorkerConfig({ DATABASE_URL, OUTSIDE_URL, OUTSIDE_SECRET }), { databaseUrl: DATABASE_URL, outside: { url, secret: OUTSIDE_SECRET }, healthFile: undefined });
  assert.equal(readWorkerConfig({ DATABASE_URL, OUTSIDE_URL: 'http://outside', OUTSIDE_SECRET, HEALTH_FILE: '/tmp/x' }).healthFile, '/tmp/x');
  for (const OUTSIDE_URL of [
    undefined, '', 'outside:4000', 'file:///etc/passwd', 'not an address', 'http://user:hidden@outside', 'http://hidden@outside', 'http://outside/?key=hidden', 'http://outside/#hidden',
    'http://pay.example', 'http://192.168.1.5:4000', 'http://[2001:db8::1]:4000', // Over a network, only https hides what is sent.
  ]) {
    assert.throws(() => readWorkerConfig({ DATABASE_URL, OUTSIDE_URL, OUTSIDE_SECRET }),
      ({ message }: Error) => message.includes('OUTSIDE_URL') && !message.includes('hidden'), OUTSIDE_URL);
  }
  for (const secret of [undefined, '', 'hidden']) {
    assert.throws(() => readWorkerConfig({ DATABASE_URL, OUTSIDE_URL: 'http://outside', OUTSIDE_SECRET: secret }),
      ({ message }: Error) => message.includes('OUTSIDE_SECRET') && !message.includes('hidden'));
  }
});

test('an error about a database address does not show the address, which holds a password', () => {
  const wrong = 'mysql://user:secret-password@db/booking';
  for (const read of [
    () => readConfig({ DATABASE_URL: wrong }),
    () => readSetupConfig({ OWNER_DATABASE_URL: wrong, APP_DATABASE_PASSWORD: 'app', WORKER_DATABASE_PASSWORD: 'worker' }),
  ]) {
    assert.throws(read, (error: Error) => /DATABASE_URL/.test(error.message) && !error.message.includes('secret-password'));
  }
});
