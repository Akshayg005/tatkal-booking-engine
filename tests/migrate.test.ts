import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from 'pg';
import { book, cancelBooking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { DATABASE_URL, PASSWORDS, appDatabase, withDatabase } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

/** An empty database and an empty migrations folder, both removed after the test. */
async function setUp(t: TestContext) {
  const name = `booking_test_migrate_${process.pid}`;
  const admin = new Client({ connectionString: withDatabase('postgres') });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const folder = await mkdtemp(path.join(tmpdir(), 'migrations-'));
  t.after(async () => {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
    await rm(folder, { recursive: true });
  });
  const url = withDatabase(name);
  const tables = async () => {
    const client = new Client({ connectionString: url });
    await client.connect();
    const { rows } = await client.query<{ name: string }>(
      "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
    await client.end();
    return rows.map((row) => row.name);
  };
  return {
    tables,
    write: (file: string, sql: string) => writeFile(path.join(folder, file), sql),
    run: () => migrate(url, PASSWORDS, folder),
  };
}

test('new files are applied once, in order', async (t) => {
  const { write, run, tables } = await setUp(t);
  await write('0002-b.sql', 'ALTER TABLE a RENAME TO b');
  await write('0001-a.sql', 'CREATE TABLE a (n integer)');
  assert.deepEqual(await run(), ['0001-a.sql', '0002-b.sql']);
  assert.deepEqual(await run(), []);
  await write('0003-c.sql', 'CREATE TABLE c (n integer)');
  assert.deepEqual(await run(), ['0003-c.sql']);
  assert.deepEqual(await tables(), ['b', 'c', 'migrations']);
});

test('two runners at the same moment apply everything once', async (t) => {
  const { write, run } = await setUp(t);
  await write('0001-a.sql', 'CREATE TABLE a (n integer); SELECT pg_sleep(0.3)');
  const results = await Promise.all([run(), run(), run()]);
  assert.deepEqual(results.map((applied) => applied.length).sort(), [0, 0, 1]);
});

test('if one file fails, nothing changes', async (t) => {
  const { write, run, tables } = await setUp(t);
  await write('0001-a.sql', 'CREATE TABLE a (n integer)');
  await write('0002-b.sql', 'CREATE TABLE b (n integer); SELECT 1/0');
  await assert.rejects(run(), { message: 'migration 0002-b.sql failed' });
  assert.deepEqual(await tables(), []);
});

test('a file that was applied cannot be edited, removed or preceded by a new one', async (t) => {
  const { write, run } = await setUp(t);
  await write('0002-a.sql', 'CREATE TABLE a (n integer)');
  await run();
  await write('0002-a.sql', 'CREATE TABLE a (n bigint)');
  await assert.rejects(run(), /0002-a\.sql was already applied/);
  await write('0002-a.sql', 'CREATE TABLE a (n integer)');
  await run();
  await write('0001-late.sql', 'CREATE TABLE late (n integer)');
  await assert.rejects(run(), /0002-a\.sql was already applied/);
});

test('an error names the file that caused it', async (t) => {
  const { write, run } = await setUp(t);
  await write('0001-a.sql', 'CREATE TABLE a (n integer)');
  await write('0002-b.sql', 'SELECT 1/0');
  await assert.rejects(run(), { message: 'migration 0002-b.sql failed' });
});

test('a cancelled booking stays cancelled, even if our code asks otherwise', async (t) => {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const train = await addTrain({ stations: ['A', 'B'], berths: 1 });
  const booking = await book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' }, randomUUID());
  assert.ok(typeof booking === 'object');
  await cancelBooking(pool, booking.id);
  for (const value of ['NULL', "now() + interval '1 day'"]) {
    const change = `UPDATE bookings SET cancelled_at = ${value} WHERE id = $1`;
    await assert.rejects(pool.query(change, [booking.id]), /permission denied/, value);
    await assert.rejects(asOwner((owner) => owner.query(change, [booking.id])), /cancellation cannot be changed/, value);
  }
});

test('the server\'s database user cannot change tables, delete bookings or rewrite them', async (t) => {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const { rows } = await pool.query("SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user");
  assert.deepEqual(rows, [{ rolsuper: false, rolcreatedb: false, rolcreaterole: false }]);
  for (const sql of [
    'CREATE TABLE mine (n integer)', 'CREATE TEMP TABLE mine (n integer)', 'DROP TABLE bookings', 'DELETE FROM bookings',
    'TRUNCATE bookings', 'UPDATE bookings SET berth_id = 1', "UPDATE bookings SET passenger_name = 'x'",
    'UPDATE bookings SET hold_expires_at = now()', 'UPDATE bookings SET fare_paise = 1', 'UPDATE fares SET paise_per_part = 1',
    'UPDATE payments SET amount_paise = 1', 'DELETE FROM payments', "INSERT INTO bookings (payment_id) VALUES ('x')", 'INSERT INTO bookings (fare_paise) VALUES (1)', 'DELETE FROM outbox',
    'ALTER TABLE bookings DROP CONSTRAINT no_berth_sold_twice', "INSERT INTO trains VALUES ('12345', 'x')",
    'SELECT * FROM migrations',
    'UPDATE outbox SET done_at = now()', "UPDATE outbox SET next_try_at = 'infinity'", 'UPDATE outbox SET attempts = 0', // Only the worker's.
  ]) {
    await assert.rejects(pool.query(sql), /permission denied|must be owner/, sql);
  }
});

test('the worker\'s database user can only end holds and work through the jobs', async (t) => {
  const pool = createPool(appDatabase('booking_test', 'booking_worker'));
  t.after(() => pool.end());
  const { rows } = await pool.query("SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user");
  assert.deepEqual(rows, [{ rolsuper: false, rolcreatedb: false, rolcreaterole: false }]);
  for (const sql of [
    'CREATE TABLE mine (n integer)', 'DELETE FROM bookings', "INSERT INTO bookings (passenger_name) VALUES ('x')", 'UPDATE bookings SET payment_id = NULL',
    'SELECT idempotency_key FROM bookings', "INSERT INTO payments (id, amount_paise) VALUES ('x', 1)", "INSERT INTO outbox (kind) VALUES ('refund')",
    'UPDATE outbox SET payment_id = NULL', "UPDATE outbox SET kind = 'refund'", 'DELETE FROM outbox', "SELECT lock_payment('x')", 'SELECT * FROM migrations',
  ]) {
    await assert.rejects(pool.query(sql), /permission denied|must be owner/, sql);
  }
});
