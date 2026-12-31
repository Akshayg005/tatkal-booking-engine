// I3: a request that is sent again never books twice, whatever happened to the first answer (0015).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import type { Booking } from '../src/bookings.ts';
import { createPools } from '../src/db.ts';
import { DATABASE_URL, appForTest, openFirst } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

/** A train from A to D, and a way to send the same booking with a key of our choice. */
async function setUp(t: TestContext, berths: number, pools = createPools(DATABASE_URL)) {
  const app = appForTest(t, DATABASE_URL, pools);
  const train = await addTrain({ stations: ['A', 'B', 'C', 'D'], berths });
  const send = (key: string | undefined, change: object = {}) => app.inject({
    method: 'POST', url: '/bookings',
    headers: key === undefined ? {} : { 'idempotency-key': key },
    payload: { train, date: DATE, class: 'SL', from: 'A', to: 'C', passengerName: 'Asha', ...change },
  });
  const sold = async () => (await asOwner((owner) => owner.query<{ id: string }>(
    'SELECT id FROM bookings WHERE train_number = $1', [train]))).rows.map(({ id }) => id);
  return { app, train, send, sold };
}

test('I3: the same request again gives the same booking, and sells nothing more', async (t) => {
  const { send, sold } = await setUp(t, 3);
  const key = randomUUID();
  const first = await send(key);
  assert.equal(first.statusCode, 201, first.body);
  for (const same of [key, key.toUpperCase()]) {
    const repeat = await send(same);
    assert.equal(repeat.statusCode, 201, repeat.body);
    assert.deepEqual(repeat.json(), first.json());
  }
  assert.deepEqual(await sold(), [first.json<Booking>().id]);
});

test('I3: many copies at the same moment sell one berth, and all get the same booking', async (t) => {
  const pools = createPools(DATABASE_URL);
  const { send, sold } = await setUp(t, 30, pools);
  await openFirst(pools.sales);
  for (let round = 0; round < 10; round += 1) {
    const key = randomUUID();
    const answers = await Promise.all(Array.from({ length: 10 }, () => send(key)));
    for (const answer of answers) {
      assert.equal(answer.statusCode, 201, answer.body);
      assert.deepEqual(answer.json(), answers[0]?.json());
    }
    assert.equal((await sold()).length, round + 1);
  }
});

test('I3: a repeat for the last berth gets the booking, not "sold out"', async (t) => {
  const { send } = await setUp(t, 1);
  const key = randomUUID();
  const first = await send(key);
  assert.equal((await send(randomUUID())).json<{ error: string }>().error, 'sold_out');
  assert.deepEqual((await send(key)).json(), first.json());
});

test('I3: a late repeat of a cancelled booking does not book again', async (t) => {
  const { app, send, sold } = await setUp(t, 2);
  const key = randomUUID();
  const { id } = (await send(key)).json<Booking>();
  await app.inject({ method: 'POST', url: `/bookings/${id}/cancel` });
  const repeat = await send(key);
  assert.equal(repeat.statusCode, 201, repeat.body);
  assert.equal(repeat.json<Booking>().id, id);
  assert.equal(repeat.json<Booking>().status, 'cancelled');
  assert.equal((await sold()).length, 1);
});

test('a key that was used for something else is refused, and nothing is booked', async (t) => {
  const { train, send, sold } = await setUp(t, 3);
  await asOwner(async (owner) => {
    await owner.query("INSERT INTO runs (train_number, departs_on) VALUES ($1, '2030-06-16')", [train]);
    await owner.query("INSERT INTO berths (train_number, class, coach, number) VALUES ($1, '3A', 'B1', 1)", [train]);
  });
  const key = randomUUID();
  await send(key);
  for (const change of [{ from: 'B' }, { to: 'D' }, { date: '2030-06-16' }, { class: '3A' }, { passengerName: 'Ravi' }]) {
    const response = await send(key, change);
    assert.equal(response.statusCode, 422, JSON.stringify(change));
    assert.equal(response.json<{ error: string }>().error, 'key_reused');
  }
  assert.equal((await sold()).length, 1);
});

test('a refusal is not remembered: the same key books once a berth is free', async (t) => {
  const { app, send } = await setUp(t, 1);
  const { id } = (await send(randomUUID())).json<Booking>();
  const key = randomUUID();
  assert.equal((await send(key)).json<{ error: string }>().error, 'sold_out');
  await app.inject({ method: 'POST', url: `/bookings/${id}/cancel` });
  assert.equal((await send(key)).statusCode, 201);
});

test('a booking without a proper key is refused', async (t) => {
  const { send, sold } = await setUp(t, 1);
  const key = randomUUID();
  for (const bad of [undefined, '', '42', `"${key}"`, `urn:uuid:${key}`, `${key}, ${randomUUID()}`]) {
    const response = await send(bad);
    assert.equal(response.statusCode, 400, String(bad));
    assert.equal(response.json<{ error: string }>().error, 'bad_request');
  }
  assert.deepEqual(await sold(), []);
});

test('I3: the database refuses a second booking with the same key, or one without a key, even if our code asks for it', async (t) => {
  const { train } = await setUp(t, 2);
  const key = randomUUID();
  await asOwner(async (owner) => {
    const insert = (berth: number) => owner.query(`
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
      SELECT $1, r.id, b.id, 0, 1, 'Asha', $3, 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number)
      WHERE train_number = $1 AND b.number = $2`, [train, berth, key]);
    await insert(1);
    await assert.rejects(insert(2), /one_booking_per_key/);
    await assert.rejects(owner.query(`
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, status, hold_expires_at)
      SELECT $1, r.id, b.id, 1, 2, 'Asha', 'held', now() FROM runs r JOIN berths b USING (train_number) WHERE train_number = $1`, [train]),
    /idempotency_key/);
  });
});

test('I3: a key that is easy to guess is refused', async (t) => {
  const { send, sold } = await setUp(t, 1);
  for (const key of ['00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff', '6ba7b810-9dad-11d1-80b4-00c04fd430c8']) {
    assert.equal((await send(key)).statusCode, 400, key);
  }
  assert.deepEqual(await sold(), []);
});
