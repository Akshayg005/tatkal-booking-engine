import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { book, cancelBooking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { stopOnOldTables } from '../src/check-tables.ts';
import { MIGRATIONS, migrate } from '../src/migrate.ts';
import { DATABASE_URL, PASSWORDS, PAYMENT_SECRET, QUEUE_SECRET, appDatabase, withDatabase } from './helpers.ts';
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
    name,
    folder,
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

test('SEC-044: settings that a limited user has stored for itself are gone after the next setup', async (t) => {
  const { name, run } = await setUp(t);
  await run();
  const stored = () => asOwner(async (owner) => (await owner.query<{ user: string; everywhere: boolean }>(`
    SELECT r.rolname AS user, s.setdatabase = 0 AS everywhere FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
    WHERE r.rolname LIKE 'booking\\_%' AND (s.setdatabase = 0 OR s.setdatabase = (SELECT oid FROM pg_database WHERE datname = $1)) ORDER BY 1, 2`, [name])).rows);
  for (const user of ['booking_app', 'booking_worker'] as const) {
    const pool = createPool(appDatabase(name, user), { max: 1 });
    await pool.query(`ALTER ROLE ${user} IN DATABASE ${name} SET default_transaction_read_only = on`);
    await pool.query(`ALTER ROLE ${user} SET application_name = 'left behind'`); // Harmless, because other tests use this user at the same time.
    const gone = once(pool, 'remove');
    await pool.end();
    await gone;
  }
  assert.ok((await stored()).length >= 2);
  await run();
  assert.deepEqual(await stored(), []);
});

test('a program whose tables are too old stops, and on newer tables it goes on', async (t) => {
  const { name, folder, write, run } = await setUp(t);
  await write('0001-a.sql', 'SELECT 1');
  await write('0002-b.sql', 'SELECT 1');
  const pool = createPool(withDatabase(name));
  const stopped: string[] = [];
  const look = () => stopOnOldTables(pool, (reason) => stopped.push(reason), folder);
  await look(); // No tables at all.
  assert.match(stopped.pop() ?? '', /lacks 0002-b\.sql/);
  await run();
  await look();
  await write('0003-c.sql', 'SELECT 1');
  await look();
  assert.deepEqual(stopped.splice(0), ['the database lacks 0003-c.sql. Run src/setup.ts first.']);
  await run();
  await rm(path.join(folder, '0003-c.sql')); // The version before.
  await look();
  const gone = once(pool, 'remove'); // Before setUp drops the database.
  await pool.end();
  await gone;
  assert.deepEqual(stopped, []);
});

test('a program looks again until the database answers', async (t) => {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const [query, stopped] = [pool.query.bind(pool), Promise.withResolvers<string>()];
  let failures = 2;
  t.mock.method(pool, 'query', (sql: string) => (failures-- > 0 ? Promise.reject(new Error('the database is starting')) : query(sql)));
  const folder = await mkdtemp(path.join(tmpdir(), 'migrations-'));
  t.after(() => rm(folder, { recursive: true }));
  await writeFile(path.join(folder, '9999-not-there.sql'), 'SELECT 1');
  await stopOnOldTables(pool, stopped.resolve, folder); // Does not wait for that, so the server can say that it is not ready.
  assert.equal(failures, 1);
  assert.match(await stopped.promise, /9999-not-there/);
});

test('the server and the worker do not start on tables from before their version, and do on complete ones', async (t) => {
  const { name, folder, run } = await setUp(t);
  for (const file of (await readdir(MIGRATIONS)).sort().slice(0, 10)) await copyFile(path.join(MIGRATIONS, file), path.join(folder, file));
  await run();
  for (const [file, user] of [['server.ts', 'booking_app'], ['worker.ts', 'booking_worker']] as const) {
    const { status, stdout } = spawnSync(process.execPath, [fileURLToPath(new URL(`../src/${file}`, import.meta.url))], {
      encoding: 'utf8', timeout: 10_000, env: {
        ...process.env, DATABASE_URL: appDatabase(name, user), PORT: '1', PAYMENT_SECRET, QUEUE_SECRET, OUTSIDE_URL: 'http://127.0.0.1:1', OUTSIDE_SECRET: 'only-for-the-tests-as-well',
      },
    });
    assert.equal(status, 1, file);
    assert.match(stdout, /the database lacks 00.*Run src\/setup\.ts first/, file);
    assert.doesNotMatch(stdout, /listening|worker started/);
  }
  for (const file of await readdir(MIGRATIONS)) await copyFile(path.join(MIGRATIONS, file), path.join(folder, file));
  await run();
  for (const user of ['booking_app', 'booking_worker'] as const) { // With all tables there, both may see that.
    const pool = createPool(appDatabase(name, user));
    await stopOnOldTables(pool, (reason) => assert.fail(`${user}: ${reason}`));
    const gone = once(pool, 'remove');
    await pool.end();
    await gone;
  }
});
