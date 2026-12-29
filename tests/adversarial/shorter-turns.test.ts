// Attacks on migration 0011 and what came with it: many trains whose holds end together (0016), and berths that become free for many at once (0020).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';
import { book } from '../../src/bookings.ts';
import { createPool } from '../../src/db.ts';
import { expireHolds, Resting } from '../../src/jobs.ts';
import { migrate } from '../../src/migrate.ts';
import { PASSWORDS, appDatabase, withDatabase } from '../helpers.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';

const DATABASE = 'booking_test_turns_attack'; // Its own, because it ends every hold that it finds.
const drop = () => asOwner((owner) => owner.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`), 'postgres');

before(async () => {
  await drop();
  await asOwner((owner) => owner.query(`CREATE DATABASE ${DATABASE}`), 'postgres');
  await migrate(withDatabase(DATABASE), PASSWORDS);
  await asOwner((owner) => owner.query('CREATE SEQUENCE test_trains'), DATABASE);
});
after(drop);

function openPool(t: TestContext, user: keyof typeof PASSWORDS = 'booking_app'): Pool {
  const pool = createPool(appDatabase(DATABASE, user));
  t.after(() => pool.end());
  return pool;
}

test('when enough berths become free for everybody who asked to wait, nobody is told just_sold, also if their turn took a second', async (t) => {
  const pools = [openPool(t), openPool(t)] as const;
  const people = 12;
  const ask = (pool: Pool, train: string, waitlist: boolean) =>
    book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha', waitlist }, randomUUID());
  for (let round = 0; round < 5; round += 1) {
    const train = await addTrain({ stations: ['A', 'B'], berths: people }, DATABASE);
    for (let i = 0; i < people; i += 1) assert.ok(typeof await ask(pools[0], train, false) === 'object');
    const client = await pools[0].connect();
    let asking: ReturnType<typeof ask>[];
    try {
      await client.query('BEGIN');
      await client.query("UPDATE bookings SET status = 'cancelled' WHERE train_number = $1", [train]); // Has the turn until COMMIT.
      asking = Array.from({ length: people }, (_, i) => ask(pools[i % 2 === 0 ? 0 : 1], train, true));
      await sleep(1_200);
      await client.query('COMMIT');
    } finally {
      client.release(true);
    }
    const answers = (await Promise.all(asking)).map((answer) => typeof answer === 'string' ? answer : answer.status);
    assert.deepEqual(answers, Array.from({ length: people }, () => 'held'), `round ${round}`); // One berth for each, and nobody else is buying.
  }
});

test('I2: holds of 500 trains that are over at the same moment are ended a hundred at a time, not train by train', async (t) => {
  const worker = openPool(t, 'booking_worker');
  await asOwner(async (owner) => {
    await owner.query("INSERT INTO trains SELECT (90000 + i)::text, 'Test Express' FROM generate_series(1, 500) i");
    await owner.query("INSERT INTO stops SELECT number, i, chr(65 + i) FROM trains, generate_series(0, 1) i WHERE number LIKE '9%'");
    await owner.query("INSERT INTO runs (train_number, departs_on) SELECT number, $1 FROM trains WHERE number LIKE '9%'", [DATE]);
    await owner.query("INSERT INTO fares SELECT number, 'SL', 15000 FROM trains WHERE number LIKE '9%'");
    await owner.query("INSERT INTO berths (train_number, class, coach, number) SELECT number, 'SL', 'S1', 1 FROM trains WHERE number LIKE '9%'");
    await owner.query(`
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
      SELECT r.train_number, r.id, b.id, 0, 1, 'Asha', gen_random_uuid(), 'held', now()
      FROM runs r JOIN berths b USING (train_number) WHERE r.train_number LIKE '9%'`);
  }, DATABASE);
  const start = performance.now();
  let rounds = 1;
  while ((await expireHolds(worker)).more) rounds += 1;
  t.diagnostic(`${rounds} rounds, ${Math.round(performance.now() - start)} ms`);
  const { rowCount } = await worker.query("SELECT FROM bookings WHERE status = 'expired'");
  assert.equal(rowCount, 500);
  assert.equal(rounds, 6); // The last one finds nothing. Train by train there were 501, and that took more than three seconds. A count does not depend on the machine.
});

test('I2, I4: holds of many trains that are over together are ended, and the berths go to the people in line, however long the lines are', async (t) => {
  const worker = openPool(t, 'booking_worker');
  await asOwner(async (owner) => {
    await owner.query("INSERT INTO trains SELECT (80000 + i)::text, 'Test Express' FROM generate_series(1, 4) i");
    await owner.query("INSERT INTO stops SELECT number, i, chr(65 + i) FROM trains, generate_series(0, 2) i WHERE number LIKE '8%'");
    await owner.query("INSERT INTO runs (train_number, departs_on) SELECT number, $1 FROM trains WHERE number LIKE '8%'", [DATE]);
    await owner.query("INSERT INTO fares SELECT number, 'SL', 15000 FROM trains WHERE number LIKE '8%'");
    await owner.query("INSERT INTO berths (train_number, class, coach, number) SELECT number, 'SL', 'S1', n FROM trains, generate_series(1, 25) n WHERE number LIKE '8%'");
    await owner.query('SET session_replication_role = replica'); // No trigger runs, so that thousands of rows take no time.
    await owner.query(`
      INSERT INTO bookings (train_number, run_id, class, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at, fare_paise)
      SELECT r.train_number, r.id, 'SL', b.id, 0, 1, 'holds', gen_random_uuid(), 'held', now(), 15000 FROM runs r JOIN berths b USING (train_number) WHERE r.train_number LIKE '8%'
      UNION ALL
      SELECT r.train_number, r.id, 'SL', b.id, 1, 2, 'paid', gen_random_uuid(), 'confirmed', NULL, 15000 FROM runs r JOIN berths b USING (train_number) WHERE r.train_number LIKE '8%'`);
    await owner.query(`
      INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status, waitlist_number, fare_paise)
      SELECT r.train_number, r.id, 'SL', 0, CASE WHEN i > 4000 THEN 1 ELSE 2 END, CASE WHEN i > 4000 THEN 'fits' ELSE 'waits' END, gen_random_uuid(), 'waiting', nextval('waitlist_numbers'), 15000
      FROM generate_series(1, 4025) i, runs r WHERE r.train_number LIKE '8%' ORDER BY i`); // The first 4,000 want the whole trip, and nobody can have that.
  }, DATABASE);
  const start = performance.now();
  const failures: unknown[] = [];
  const resting = new Resting();
  while ((await expireHolds(worker, resting, (_level, message) => failures.push(message))).more);
  t.diagnostic(`${Math.round(performance.now() - start)} ms`);
  assert.deepEqual(failures, []);
  const { rows } = await openPool(t).query("SELECT passenger_name, status, count(*)::integer FROM bookings WHERE train_number LIKE '8%' GROUP BY 1, 2 ORDER BY 1, 2");
  assert.deepEqual(rows, [
    { passenger_name: 'fits', status: 'held', count: 100 }, { passenger_name: 'holds', status: 'expired', count: 100 },
    { passenger_name: 'paid', status: 'confirmed', count: 100 }, { passenger_name: 'waits', status: 'waiting', count: 16_000 },
  ]);
});
