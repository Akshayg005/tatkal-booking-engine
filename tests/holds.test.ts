// A hold ends exactly once (I2). These tests take the steps as the server's own database user, without our code, because the rule
// must hold for every program that uses that name. payments.test.ts does the same through our code.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool, PoolClient } from 'pg';
import { buildApp } from '../src/app.ts';
import { book, cancelBooking, findBooking, type Booking } from '../src/bookings.ts';
import { createPool, createPools } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { PASSWORDS, DATABASE_URL, PAYMENT_SECRET, withDatabase, withNewKey } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const LONG = 300;
const OVER = 0; // The deadline is the moment of the booking itself, so nobody has to wait for it.

/** A train with one berth, and holds on it. */
async function setUp(t: TestContext) {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const train = await addTrain({ stations: ['A', 'B', 'C', 'D'], berths: 1 });
  const wanted = { train, date: DATE, class: 'SL', from: 'A', to: 'D', passengerName: 'Asha' };
  const hold = async (holdSeconds: number): Promise<Booking> => {
    const result = await book(pool, wanted, randomUUID(), { holdSeconds });
    assert.ok(typeof result === 'object', JSON.stringify(result));
    return result;
  };
  return { pool, train, wanted, hold };
}

/** Asks for a step without looking at the state first, as careless code would. Only "confirmed" comes with a payment, if there is none yet. */
const step = (pool: Pick<Pool, 'query'>, id: string, to: string) => pool.query(`
  WITH paid AS (INSERT INTO payments (id, booking_id, amount_paise) SELECT gen_random_uuid()::text, id, fare_paise FROM bookings WHERE id = $1 AND $2 = 'confirmed' RETURNING id)
  UPDATE bookings SET status = $2, payment_id = coalesce(payment_id, (SELECT id FROM paid))
  WHERE id = $1`, [id, to]);

const STATES = ['waiting', 'held', 'confirmed', 'expired', 'cancelled'];
for (const [start, before, holdSeconds, allowed] of [
  ['a hold before its deadline', [], LONG, ['held', 'confirmed', 'cancelled']],
  ['a hold after its deadline', [], OVER, ['held', 'expired']],
  ['a confirmed booking', ['confirmed'], LONG, ['confirmed', 'cancelled']],
  ['a cancelled hold', ['cancelled'], LONG, ['cancelled']],
  ['a cancelled booking', ['confirmed', 'cancelled'], LONG, ['cancelled']],
  ['an expired hold', ['expired'], OVER, ['expired']],
] as const) {
  test(`I2: ${start} can only become: ${allowed.join(', ')}`, async (t) => {
    const { pool, hold } = await setUp(t);
    for (const to of STATES) {
      const { id } = await hold(holdSeconds);
      for (const each of before) await step(pool, id, each);
      const { rows: [old] } = await pool.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [id]);
      const refused = await step(pool, id, to).then(({ rowCount }) => rowCount === 0, (error: Error) => /cannot go from|not over yet/.test(error.message));
      assert.equal(refused, !(allowed as readonly string[]).includes(to), to);
      const { rows: [now] } = await pool.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [id]);
      assert.equal(now?.status, refused ? old?.status : to);
      await asOwner((owner) => owner.query('DELETE FROM bookings WHERE id = $1', [id])); // Makes room for the next one.
    }
  });
}

test('I2: a new booking can only be a hold that ends within an hour, and its deadline never moves', async (t) => {
  const { pool, train, hold } = await setUp(t);
  const insert = (status: string, deadline: string) => pool.query(`
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
    SELECT $1, r.id, b.id, 0, 3, 'Asha', gen_random_uuid(), '${status}', ${deadline}
    FROM runs r JOIN berths b USING (train_number) WHERE train_number = $1`, [train]);
  for (const [status, deadline] of [
    ['confirmed', "now() + interval '1 minute'"], ['expired', 'now()'], ['cancelled', 'now()'], ['held', 'NULL'],
    ['held', "'infinity'"], ['held', "'-infinity'"], ['held', "now() - interval '1 second'"], ['held', "now() + interval '61 minutes'"],
  ] as const) await assert.rejects(insert(status, deadline), /a new booking is a hold/, `${status} ${deadline}`);

  const { id } = await hold(LONG);
  const later = "UPDATE bookings SET hold_expires_at = hold_expires_at + interval '1 hour' WHERE id = $1";
  await assert.rejects(pool.query(later, [id]), /permission denied/);
  await assert.rejects(asOwner((owner) => owner.query(later, [id])), /deadline of a hold cannot be moved/);
});

async function withTwoConnections<T>(pool: Pool, work: (a: PoolClient, b: PoolClient) => Promise<T>): Promise<T> {
  const [a, b] = [await pool.connect(), await pool.connect()];
  try {
    return await work(a, b);
  } finally {
    a.release(true);
    b.release(true);
  }
}

async function untilBlocked(pool: Pool, pid: number | undefined): Promise<void> {
  const giveUp = Date.now() + 1500;
  for (;;) {
    const { rows } = await pool.query<{ blocked: boolean }>('SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [pid]);
    if (rows[0]?.blocked) return;
    if (Date.now() > giveUp) throw new Error('the second step never had to wait for the first');
    await sleep(5);
  }
}

for (const [first, second, end, outcome, status] of [
  ['confirmed', 'expired', 'COMMIT', /cannot go from confirmed to expired/, 'confirmed'],
  ['confirmed', 'expired', 'ROLLBACK', /^1 changed$/, 'expired'],
  ['expired', 'confirmed', 'COMMIT', /cannot go from expired to confirmed/, 'expired'],
  ['expired', 'confirmed', 'ROLLBACK', /^0 changed$/, 'held'], // Too late to confirm by now. The next try to expire it succeeds.
] as const) {
  test(`I2: "${second}" waits for "${first}" (${end}), and then the hold is ${status}`, async (t) => {
    const { pool, hold } = await setUp(t);
    const { id, answer } = await withTwoConnections(pool, async (paying, expiring) => {
      const [leader, follower] = first === 'confirmed' ? [paying, expiring] : [expiring, paying];
      const { rows: [{ pid } = {}] } = await follower.query<{ pid?: number }>('SELECT pg_backend_pid() AS pid');
      const booking = await hold(1);
      await paying.query('BEGIN'); // In time, whatever happens later.
      if (first === 'confirmed') await step(paying, booking.id, 'confirmed');
      await sleep(1050);
      await expiring.query('BEGIN');
      if (first === 'expired') await step(expiring, booking.id, 'expired');

      const waiting = step(follower, booking.id, second).then(({ rowCount }) => `${rowCount} changed`, (error: Error) => error.message);
      await untilBlocked(pool, pid); // Without this, the two might never have met.
      await leader.query(end);
      const answered = await waiting;
      await follower.query('COMMIT');
      return { id: booking.id, answer: answered };
    });
    assert.match(answer, outcome);
    const { rows } = await pool.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [id]);
    assert.deepEqual(rows, [{ status }]);
  });
}

test('I2, I6: a transaction that began in time cannot confirm or cancel a hold after its deadline', async (t) => {
  const { pool, hold } = await setUp(t);
  await withTwoConnections(pool, async (client) => {
    const { id } = await hold(0.5);
    await client.query('BEGIN');
    await sleep(550);
    for (const late of ['confirmed', 'cancelled']) assert.equal((await step(client, id, late)).rowCount, 0, late);
    await client.query('COMMIT');
    assert.equal((await findBooking(pool, id))?.status, 'held'); // Until it is ended.
  });
});

test('a buyer has the time from the settings to pay, and sees the price of the whole journey', async (t) => {
  const { train, wanted } = await setUp(t);
  const app = buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools: createPools(DATABASE_URL), logger: false, holdSeconds: 77 });
  t.after(() => app.close());
  const response = await app.inject({ method: 'POST', url: '/bookings', headers: withNewKey(), payload: { ...wanted, to: 'C' } });
  assert.equal(response.statusCode, 201, response.body);
  const { status, farePaise, holdExpiresAt = '' } = response.json<Booking>();
  assert.deepEqual({ status, farePaise }, { status: 'held', farePaise: 2 * 15_000 });
  assert.match(holdExpiresAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  const { rows } = await asOwner((owner) => owner.query<{ seconds: number }>(
    'SELECT extract(epoch FROM hold_expires_at - booked_at)::float AS seconds FROM bookings WHERE train_number = $1', [train]));
  assert.deepEqual(rows, [{ seconds: 77 }]);
});

test('after the deadline every answer says "held" with a deadline in the past, and "expired" only once the hold is ended', async (t) => {
  const { pool, wanted } = await setUp(t);
  const app = buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools: createPools(DATABASE_URL), logger: false, holdSeconds: OVER });
  t.after(() => app.close());
  const headers = withNewKey();
  const ask = () => app.inject({ method: 'POST', url: '/bookings', headers, payload: wanted });
  const { id } = (await ask()).json<Booking>();
  const answers = async () => [
    await ask(), await app.inject({ method: 'GET', url: `/bookings/${id}` }),
    await app.inject({ method: 'POST', url: `/bookings/${id}/cancel` }),
  ].map((answer) => answer.json<Booking>());
  for (const seen of await answers()) {
    assert.deepEqual([seen.id, seen.status], [id, 'held']);
    assert.ok(Date.parse(seen.holdExpiresAt ?? '') <= Date.now()); // So a client can tell that the decision is still open.
  }
  assert.equal(await book(pool, wanted, randomUUID()), 'sold_out');
  await step(pool, id, 'expired');
  for (const seen of await answers()) assert.deepEqual([seen.id, seen.status, seen.holdExpiresAt], [id, 'expired', undefined]);
  assert.equal(typeof await book(pool, wanted, randomUUID()), 'object');
});

test('cancelling a hold frees its berth', async (t) => {
  const { pool, hold } = await setUp(t);
  const { id } = await hold(LONG);
  assert.equal((await cancelBooking(pool, id))?.status, 'cancelled');
  assert.equal((await hold(LONG)).berth, 1);
});

test('the database works out the price and the time of a cancellation itself', async (t) => {
  const { pool, train, hold } = await setUp(t);
  // Even the owner cannot ask for another price. The server's user may not write either of the two at all: see migrate.test.ts.
  const { rows: [cheap] } = await asOwner((owner) => owner.query<{ id: string; fare: number }>(`
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at, fare_paise)
    SELECT $1, r.id, b.id, 0, 3, 'Asha', gen_random_uuid(), 'held', now(), 1
    FROM runs r JOIN berths b USING (train_number) WHERE train_number = $1 RETURNING id, fare_paise AS fare`, [train]));
  assert.equal(cheap?.fare, 3 * 15_000);
  await step(pool, cheap.id, 'expired');
  const { id } = await hold(LONG);
  const { rows } = await asOwner((owner) => owner.query<{ now: boolean }>(
    "UPDATE bookings SET status = 'cancelled', cancelled_at = '1970-01-01' WHERE id = $1 RETURNING cancelled_at = now() AS now", [id]));
  assert.deepEqual(rows, [{ now: true }]);
});

test('a berth without a price cannot exist, so nothing is ever sold for free', async (t) => {
  const { train } = await setUp(t);
  await assert.rejects(asOwner(async (owner) => {
    await owner.query("DELETE FROM fares WHERE train_number = $1 AND class = '1A'", [train]);
    await owner.query("INSERT INTO berths (train_number, class, coach, number) VALUES ($1, '1A', 'H1', 1)", [train]);
  }), /foreign key/);
});

test('bookings from before there were holds stay what they were', async (t) => {
  const name = `booking_test_old_bookings_${process.pid}`;
  const folder = await mkdtemp(path.join(tmpdir(), 'migrations-'));
  await asOwner((owner) => owner.query(`CREATE DATABASE ${name}`), 'postgres');
  const pool = createPool(withDatabase(name));
  t.after(async () => {
    await pool.end();
    await asOwner((owner) => owner.query(`DROP DATABASE ${name} WITH (FORCE)`), 'postgres');
    await rm(folder, { recursive: true });
  });
  const files = (await readdir('migrations')).filter((file) => file.endsWith('.sql'));
  const old = files.filter((file) => file < '0004');
  assert.equal(old.length, 3);
  for (const file of old) await copyFile(path.join('migrations', file), path.join(folder, file));
  await migrate(withDatabase(name), PASSWORDS, folder);
  const sold = await asOwner(async (owner) => {
    await owner.query(`INSERT INTO trains VALUES ('12345', 'Old Express');
      INSERT INTO stops VALUES ('12345', 0, 'A'), ('12345', 1, 'B');
      INSERT INTO runs (train_number, departs_on) VALUES ('12345', '${DATE}');
      INSERT INTO berths (train_number, class, coach, number) VALUES ('12345', 'SL', 'S1', 1)`);
    const { rows } = await owner.query<{ id: string }>(`
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, cancelled_at)
      SELECT '12345', r.id, b.id, 0, 1, 'Asha', gen_random_uuid(), at
      FROM runs r, berths b, unnest(ARRAY[NULL, now()]) AS at RETURNING id`);
    return rows.map(({ id }) => id);
  }, name);

  for (const file of files) await copyFile(path.join('migrations', file), path.join(folder, file));
  await migrate(withDatabase(name), PASSWORDS, folder);
  const seen = await Promise.all(sold.map((id) => findBooking(pool, id)));
  assert.deepEqual(seen.map((each) => [each?.status, each?.farePaise, each?.holdExpiresAt]),
    [['confirmed', undefined, undefined], ['cancelled', undefined, undefined]]);
  const wanted = { train: '12345', date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Ravi' };
  assert.equal(await book(pool, wanted, randomUUID()), 'sold_out');
  assert.equal((await cancelBooking(pool, sold[0] ?? ''))?.status, 'cancelled');
  assert.equal(typeof await book(pool, wanted, randomUUID()), 'object');
});
