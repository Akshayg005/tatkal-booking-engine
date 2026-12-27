// Claim: a buyer gets exactly what was asked for, and a bad request is refused rather than changed or failed.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { test, type TestContext } from 'node:test';
import type { Booking } from '../../src/bookings.ts';
import { appForTest, withNewKey } from '../helpers.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';
import { portOf } from './support.ts';

const NEXT_DATE = '2030-06-16';

async function setUp(t: TestContext, berths: number) {
  const app = appForTest(t);
  const train = await addTrain({ stations: ['A', 'B'], berths });
  const post = (change: object = {}) => app.inject({
    method: 'POST', url: '/bookings', headers: withNewKey(),
    payload: { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha', ...change },
  });
  return { app, train, post };
}

test('a sale on one day leaves the same berth free on another day', async (t) => {
  const { train, post } = await setUp(t, 1);
  await asOwner((owner) => owner.query('INSERT INTO runs (train_number, departs_on) VALUES ($1, $2)', [train, NEXT_DATE]));
  for (const date of [DATE, NEXT_DATE]) {
    const response = await post({ date });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json<Booking>().date, date);
    assert.equal((await post({ date })).statusCode, 409);
  }
});

test('a buyer never gets a berth in another class', async (t) => {
  const { train, post } = await setUp(t, 1);
  assert.equal((await post({ class: '3A' })).statusCode, 409);
  await asOwner((owner) => owner.query("INSERT INTO berths (train_number, class, coach, number) VALUES ($1, '3A', 'B1', 1)", [train]));
  const response = await post({ class: '3A' });
  assert.equal(response.statusCode, 201, response.body);
  assert.deepEqual([response.json<Booking>().class, response.json<Booking>().coach], ['3A', 'B1']);
});

test('cancelling again keeps the moment of the first cancellation', async (t) => {
  const { app, post } = await setUp(t, 1);
  const { id } = (await post()).json<Booking>();
  const cancelledAt = async () => {
    assert.equal((await app.inject({ method: 'POST', url: `/bookings/${id}/cancel` })).statusCode, 200);
    const { rows } = await asOwner((owner) => owner.query<{ at: string }>(
      'SELECT cancelled_at::text AS at FROM bookings WHERE id = $1', [id]));
    return rows[0]?.at;
  };
  const first = await cancelledAt();
  assert.ok(first);
  assert.equal(await cancelledAt(), first);
});

test('the name in the database is the name that was sent, or the request is refused', async (t) => {
  const { post } = await setUp(t, 10);
  for (const name of ['Asha', 'आशा शर्मा', '\u{1F600}'.repeat(100), 'A\ud800', '\udc00']) {
    const response = await post({ passengerName: name });
    if (response.statusCode === 400) continue;
    assert.equal(response.statusCode, 201, response.body);
    const { rows } = await asOwner((owner) => owner.query<{ name: string }>(
      'SELECT passenger_name AS name FROM bookings WHERE id = $1', [response.json<Booking>().id]));
    assert.equal(rows[0]?.name, name);
  }
});

test('a name with broken bytes is refused, not repaired', async (t) => {
  const { app, train, post } = await setUp(t, 1);
  const body = JSON.stringify({ train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'A?' });
  const payload = Buffer.from(body);
  payload[body.indexOf('?')] = 0xff; // Never valid in UTF-8.
  const response = await app.inject({ method: 'POST', url: '/bookings', payload, headers: { ...withNewKey(), 'content-type': 'application/json' } });
  assert.equal(response.statusCode, 400, response.body);
  assert.equal((await post()).statusCode, 201); // Nothing was sold.
});

test('names with marks, joiners and punctuation are accepted', async (t) => {
  const { post } = await setUp(t, 10);
  // The third one is written with a zero-width joiner, which Indian scripts need.
  for (const name of ["Asha D'Souza", 'José María', 'क्\u200dष', 'محمد علی', 'S. K. Rao-Iyer', 'O’Brien']) {
    assert.equal((await post({ passengerName: name })).statusCode, 201, name);
  }
});

test('a name starts with a visible letter, and hides no invisible characters or line breaks', async (t) => {
  const { post } = await setUp(t, 10);
  const accepted: string[] = [];
  // Zero-width space, right-to-left override, line and paragraph separators, and a "letter" that shows as a blank.
  for (const name of [
    '\u200b', '\u202eAsha', 'Asha\u200bRavi', 'Asha\u202eivaR', 'Asha\u2028Ravi', 'Asha\u2029Ravi', '\u3164', 'Asha\u3164Ravi',
  ]) {
    if ((await post({ passengerName: name })).statusCode === 201) accepted.push(JSON.stringify(name).replace(/[^ -~]/g, (c) => `U+${c.charCodeAt(0).toString(16)}`));
  }
  assert.deepEqual(accepted, []);
});

test('berths are sold in coach and berth order, whatever order they were added in', async (t) => {
  const { train, post } = await setUp(t, 0);
  await asOwner((owner) => owner.query(`INSERT INTO berths (train_number, class, coach, number)
    VALUES ($1, 'SL', 'S2', 1), ($1, 'SL', 'S1', 2), ($1, 'SL', 'S1', 1)`, [train]));
  const sold: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const { coach, berth } = (await post()).json<Booking>();
    sold.push(`${coach}-${berth}`);
  }
  assert.deepEqual(sold, ['S1-1', 'S1-2', 'S2-1']);
});

test('a method that no route has is the client\'s mistake, not our failure', async (t) => {
  const { app } = await setUp(t, 0);
  await app.listen({ port: 0, host: '127.0.0.1' });
  for (const method of ['TRACE', 'PROPFIND', 'QUERY']) {
    const socket = net.connect(portOf(app.server), '127.0.0.1');
    let answer = '';
    socket.setEncoding('utf8').on('data', (chunk: string) => { answer += chunk; });
    socket.write(`${method} /bookings HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    await once(socket, 'close');
    assert.match(answer, /^HTTP\/1\.1 4\d\d /, method);
  }
});
