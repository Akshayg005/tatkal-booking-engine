// Attacks on the waitlist (0020). Uses a database of its own, because it expires holds.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';
import { book, type Booking } from '../../src/bookings.ts';
import { createPool } from '../../src/db.ts';
import { expireHolds } from '../../src/jobs.ts';
import { migrate } from '../../src/migrate.ts';
import { PASSWORDS, appDatabase, withDatabase } from '../helpers.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';
import { until } from './support.ts';

const DATABASE = 'booking_test_line_attack';
const drop = () => asOwner((owner) => owner.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`), 'postgres');

before(async () => {
  await drop();
  await asOwner((owner) => owner.query(`CREATE DATABASE ${DATABASE}`), 'postgres');
  await migrate(withDatabase(DATABASE), PASSWORDS);
  await asOwner((owner) => owner.query('CREATE SEQUENCE test_trains'), DATABASE);
});
after(drop);

function openPool(t: TestContext, url = appDatabase(DATABASE)): Pool {
  const pool = createPool(url);
  t.after(() => pool.end());
  return pool;
}

async function ask(pool: Pool, train: string, from: string, to: string, waitlist = false): Promise<Booking> {
  const result = await book(pool, { train, date: DATE, class: 'SL', from, to, passengerName: 'Asha', waitlist }, randomUUID());
  assert.ok(typeof result === 'object', `refused with ${JSON.stringify(result)}`);
  return result;
}

/** How often PostgreSQL has looked into the index with the people in line. */
async function countLooks(): Promise<number> {
  const { rows: [index] } = await asOwner((owner) => owner.query<{ looks: number }>(
    "SELECT idx_scan::integer AS looks FROM pg_stat_user_indexes WHERE indexrelname = 'people_in_line'"), DATABASE);
  return index?.looks ?? 0;
}

test('whoever wants to wait gets the berth that became free while they waited for their turn, also if that took a second', async (t) => {
  const pool = openPool(t);
  const train = await addTrain({ stations: ['A', 'B'], berths: 1 }, DATABASE);
  const sold = await ask(pool, train, 'A', 'B');
  const client = await pool.connect();
  let asking: Promise<Booking>;
  try {
    await client.query('BEGIN');
    await client.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [sold.id]); // Has the turn, as ending 100 holds beside a long line does.
    asking = ask(pool, train, 'A', 'B', true);
    asking.catch(() => undefined); // It is awaited below.
    await sleep(1_200);
    await client.query('COMMIT');
  } finally {
    client.release(true);
  }
  assert.equal((await asking).status, 'held'); // The berth is free, and nobody else wants it.
});

test('I2, I4: a hundred holds that are over are ended, however long the line is', async (t) => {
  const pool = openPool(t);
  const worker = openPool(t, appDatabase(DATABASE, 'booking_worker'));
  const train = await addTrain({ stations: ['A', 'B', 'C'], berths: 100 }, DATABASE);
  await asOwner(async (owner) => {
    await owner.query('ANALYZE'); // As setup.ts does, before the first buyer.
    for (const from of [0, 1]) await owner.query(`
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
      SELECT $1, r.id, b.id, $2::integer, $2::integer + 1, 'Asha', gen_random_uuid(), 'held', now() + interval '1 hour'
      FROM runs r JOIN berths b USING (train_number) WHERE train_number = $1`, [train, from]);
    await owner.query(`
      INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status)
      SELECT $1, id, 'SL', 0, 2, 'Asha', gen_random_uuid(), 'waiting' FROM runs, generate_series(1, 5000) WHERE train_number = $1`, [train]);
    await owner.query('SET session_replication_role = replica'); // Only so that the time can pass.
    await owner.query("UPDATE bookings SET hold_expires_at = now() - interval '1 second' WHERE train_number = $1 AND from_stop = 0 AND status = 'held'", [train]);
  }, DATABASE);
  const before = await countLooks();
  await expireHolds(worker);
  const { rowCount } = await pool.query("SELECT FROM bookings WHERE train_number = $1 AND status = 'expired'", [train]);
  assert.equal(rowCount, 100);
  // Now PostgreSQL adds what this connection did to its counts. This function is in version 18, but so far only the documentation of the next version has it.
  await worker.query('SELECT pg_stat_force_next_flush()');
  await until('the count of looks into the index', async () => await countLooks() > before); // Without the index, every look reads the whole table.
});
