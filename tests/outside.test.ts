// The simulated payment provider and message service, alone and together with our server and worker.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildOutside, type OutsideOptions } from '../simulated/outside.ts';
import { buildApp } from '../src/app.ts';
import type { Booking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { doJob } from '../src/jobs.ts';
import { isSigned, signMessage } from '../src/payment-signature.ts';
import { portOf, until } from './adversarial/support.ts';
import { PAYMENT_SECRET, allFrom, appDatabase, withNewKey } from './helpers.ts';
import { DATE, addTrain } from './trains.ts';

const DATABASE = 'booking_test_outside'; // Of its own, because other tests empty theirs.
const OUTSIDE_SECRET = 'only-for-the-tests-as-well';

async function listen(t: TestContext, server: http.Server): Promise<string> {
  // fetch() refuses some ports with "bad port". The highest is 10080, and Windows hands out free ports from 1024 on.
  for (let port = 0; port <= 10_080; port = portOf(server)) {
    if (server.listening) { server.close(); await once(server, 'close'); }
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${portOf(server)}`;
}

/** The provider, telling a server that answers what the test wants. */
async function openProvider(t: TestContext, answers: number[] = [], options: Partial<OutsideOptions> = {}) {
  const told: Record<string, unknown>[] = [];
  const respond = async (request: http.IncomingMessage, response: http.ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    assert.ok(isSigned('payment', PAYMENT_SECRET, body, request.headers['payment-signature']));
    assert.equal(request.url, '/payments/messages');
    told.push(JSON.parse(body.toString()) as Record<string, unknown>);
    response.writeHead(answers.shift() ?? 200).end();
  };
  const serverUrl = await listen(t, http.createServer((request, response) => { respond(request, response).catch(() => response.destroy()); }));
  const url = await listen(t, buildOutside({ serverUrl, paymentSecret: PAYMENT_SECRET, outsideSecret: OUTSIDE_SECRET, ...options }));
  return { url, told };
}

const post = (url: string, body: object | string, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  fetch(url, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const pay = async (url: string, order: object) => {
  const response = await post(`${url}/pay`, order);
  assert.equal(response.status, 202);
  return ((await response.json()) as { paymentId: string }).paymentId;
};
const list = async (url: string) => (await (await fetch(url)).json()) as { items: Record<string, unknown>[]; repeats?: number };

test('the provider tells our server about a payment until it says yes, with the same payment number', async (t) => {
  const { url, told } = await openProvider(t, [500, 503]);
  const paymentId = await pay(url, { bookingId: 'b1', amountPaise: 500 });
  await until('the third try', () => told.length === 3);
  assert.deepEqual(told, Array(3).fill({ type: 'payment.succeeded', paymentId, bookingId: 'b1', amountPaise: 500 }));
  await sleep(500);
  assert.equal(told.length, 3);
  assert.equal((await list(`${url}/payments`)).items[0]?.told, 1);
});

test('a payment can fail, be reported several times, or late', async (t) => {
  const { url, told } = await openProvider(t);
  await pay(url, { bookingId: 'fails', amountPaise: 1, fails: true });
  await until('the failed payment', () => told.length === 1);
  assert.equal(told[0]?.type, 'payment.failed');
  await pay(url, { bookingId: 'copies', amountPaise: 1, copies: 3 });
  await until('three copies', () => told.length === 4);
  const start = Date.now();
  await pay(url, { bookingId: 'late', amountPaise: 1, afterSeconds: 0.5 });
  await until('the late payment', () => told.length === 5);
  assert.ok(Date.now() - start > 450);
});

test('the provider refuses an order that it cannot understand', async (t) => {
  const { url, told } = await openProvider(t);
  for (const order of [
    'not json', 'null', {}, { bookingId: 'x' }, { bookingId: 'x', amountPaise: 0 }, { bookingId: 'x', amountPaise: '5' }, { bookingId: 'x', amountPaise: 1, copies: 1000 },
    { bookingId: 'x', amountPaise: 1, afterSeconds: -1 }, { bookingId: 'x', amountPaise: 1, fails: 'no' }, { bookingId: 'x'.repeat(101), amountPaise: 1 },
  ]) assert.equal((await post(`${url}/pay`, order)).status, 400, JSON.stringify(order));
  assert.equal((await fetch(`${url}/elsewhere`)).status, 404);
  await assert.rejects(post(`${url}/pay`, 'x'.repeat(10_000)));
  assert.equal(told.length, 0);
});

test('after a clear no from our server, the provider does not repeat the payment', async (t) => {
  const { url, told } = await openProvider(t, [500, 413]);
  await pay(url, { bookingId: 'b1', amountPaise: 1, unknown: 'not kept' });
  await until('the second try', () => told.length === 2);
  await sleep(700); // The next one would come after 200 ms.
  assert.equal(told.length, 2);
  assert.deepEqual(Object.keys((await list(`${url}/payments`)).items[0] ?? {}).sort(), ['amountPaise', 'bookingId', 'paymentId', 'told']);
});

test('the provider takes no more orders than it can remember, and still answers', async (t) => {
  const { url } = await openProvider(t, [], { mostOrders: 2 });
  for (const bookingId of ['one', 'two']) await pay(url, { bookingId, amountPaise: 1 });
  assert.equal((await post(`${url}/pay`, { bookingId: 'three', amountPaise: 1 })).status, 503);
  assert.equal((await fetch(`${url}/health`)).status, 200);
});

test('a web page from elsewhere can neither pay nor read the lists', async (t) => {
  const { url, told } = await openProvider(t);
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'text/plain; application/json']) {
    assert.equal((await post(`${url}/pay`, { bookingId: 'x', amountPaise: 1 }, { 'content-type': type })).status, 415, type);
  }
  assert.equal((await fetch(`${url}/pay`, { method: 'OPTIONS' })).status, 404); // What a browser asks before it sends JSON.
  for (const host of ['evil.example', 'evil.example:4000', '127.0.0.1.evil.example', '127.0.0.1:3000.evil.example']) {
    for (const path of ['/payments', '/passenger-messages', '/refunds']) {
      const request = http.get(`${url}${path}`, { headers: { host } });
      const [response] = await once(request, 'response') as [http.IncomingMessage];
      response.resume();
      assert.equal(response.statusCode, 400, `${host} ${path}`);
    }
  }
  assert.equal(told.length, 0);
});

test('refunds and messages count only with the right signature, and only once, but a repeat hears yes as well', async (t) => {
  const { url } = await openProvider(t);
  const [first, second] = ['019b0000-0000-7000-8000-000000000001', '019b0000-0000-7000-8000-000000000002'];
  for (const path of ['refunds', 'passenger-messages']) {
    const send = (eventId: string, secret = OUTSIDE_SECRET, body = JSON.stringify({ eventId, amountPaise: 5 })) =>
      post(`${url}/${path}`, body, { signature: signMessage('job', secret, body) });
    assert.equal((await post(`${url}/${path}`, { eventId: first })).status, 401);
    assert.equal((await send(first, PAYMENT_SECRET)).status, 401);
    assert.equal((await send(first, OUTSIDE_SECRET, '{}')).status, 400);
    for (const eventId of [second, first, second]) assert.deepEqual(await (await send(eventId)).json(), { eventId });
    assert.deepEqual(await list(`${url}/${path}`), { items: [first, second].map((eventId) => ({ eventId, amountPaise: 5 })), repeats: 1 });
  }
});

test('from the hold to the refund: our server, the worker, the provider and the passenger work together', async (t) => {
  const [pool, worker] = [createPool(appDatabase(DATABASE)), createPool(appDatabase(DATABASE, 'booking_worker'))];
  t.after(() => worker.end());
  const app = buildApp({ queue: false, pools: allFrom(pool), logger: false, paymentSecret: PAYMENT_SECRET });
  t.after(() => app.close());
  const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  const url = await listen(t, buildOutside({ serverUrl, paymentSecret: PAYMENT_SECRET, outsideSecret: OUTSIDE_SECRET }));
  const train = await addTrain({ stations: ['A', 'B'], berths: 1 }, DATABASE);
  const wish = { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' };
  const { id, farePaise } = (await app.inject({ method: 'POST', url: '/bookings', headers: withNewKey(), payload: wish })).json<Booking>();

  const paymentId = await pay(url, { bookingId: id, amountPaise: farePaise, copies: 3 });
  const statusNow = async () => (await app.inject({ method: 'GET', url: `/bookings/${id}` })).json<Booking>().status;
  for (const giveUp = Date.now() + 5_000; await statusNow() !== 'confirmed'; await sleep(20)) assert.ok(Date.now() < giveUp, 'not confirmed');
  await app.inject({ method: 'POST', url: `/bookings/${id}/cancel` });
  for (const kind of ['refund', 'message'] as const) while (await doJob(worker, { url: `${url}/`, secret: OUTSIDE_SECRET }, kind, assert.fail));

  const messages = (await list(`${url}/passenger-messages`)).items.filter(({ bookingId }) => bookingId === id);
  assert.deepEqual(messages.map(({ kind, passengerName }) => [kind, passengerName]), [['booking_confirmed', 'Asha'], ['booking_cancelled', 'Asha']]);
  const refunds = (await list(`${url}/refunds`)).items.filter((refund) => refund.paymentId === paymentId);
  assert.deepEqual(refunds.map(({ amountPaise }) => amountPaise), [farePaise]);
});

test('the simulated programs do not start with one secret for both directions, or a short one', () => {
  const start = (env: object) => spawnSync(process.execPath, [fileURLToPath(new URL('../simulated/start.ts', import.meta.url))], {
    encoding: 'utf8', timeout: 10_000, env: { ...process.env, SERVER_URL: 'http://127.0.0.1:1', PORT: '0', PAYMENT_SECRET, OUTSIDE_SECRET, ...env },
  });
  for (const [env, message] of [
    [{ OUTSIDE_SECRET: PAYMENT_SECRET }, /must be different/], [{ OUTSIDE_SECRET: 'short' }, /at least 16/], [{ PAYMENT_SECRET: '' }, /at least 16/], [{ SERVER_URL: 'x' }, /SERVER_URL/],
  ] as const) {
    const { status, stderr } = start(env);
    assert.equal(status, 1);
    assert.match(stderr, message);
  }
});
