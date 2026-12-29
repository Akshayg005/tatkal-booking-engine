// Claim: new migration files apply completely or not at all, and one runner works at a time (0011).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { createPool } from '../../src/db.ts';
import { takeJob } from '../../src/jobs.ts';
import { migrate } from '../../src/migrate.ts';
import { PASSWORDS, appDatabase, withDatabase } from '../helpers.ts';

/** Empty databases and a migrations folder with these files, all removed after the test. */
async function setUp(t: TestContext, files: Record<string, string>, databases = 1) {
  const names = Array.from({ length: databases }, (_, i) => `booking_test_adversary_${process.pid}_${i}`);
  const admin = new Client({ connectionString: withDatabase('postgres') });
  await admin.connect();
  const folder = await mkdtemp(path.join(tmpdir(), 'migrations-'));
  t.after(async () => {
    for (const name of names) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
    await rm(folder, { recursive: true });
  });
  for (const name of names) await admin.query(`CREATE DATABASE ${name}`);
  for (const [file, sql] of Object.entries(files)) await writeFile(path.join(folder, file), sql);
  const tables = async () => {
    const client = new Client({ connectionString: withDatabase(names[0] ?? '') });
    await client.connect();
    const { rows } = await client.query<{ name: string }>(
      "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
    await client.end();
    return rows.map((row) => row.name);
  };
  return { admin, names, folder, tables, run: (database = 0, lockTimeout?: number) => migrate(withDatabase(names[database] ?? ''), PASSWORDS, folder, lockTimeout) };
}

test('a file with its own COMMIT cannot leave the tables half changed', async (t) => {
  const { run, tables } = await setUp(t, {
    '0001-a.sql': 'BEGIN; CREATE TABLE a (n integer); COMMIT; CREATE TABLE b (n integer); SELECT 1/0;',
  });
  await assert.rejects(run());
  assert.deepEqual(await tables(), []);
});

test('files that were just applied are accepted on the next run, whatever their names', async (t) => {
  // JavaScript sorts "-" before "r". PostgreSQL's en_US order ignores "-" at first, and puts "x" after "r".
  const { run } = await setUp(t, {
    '0002-add-x.sql': 'CREATE TABLE a (n integer)',
    '0002-addresses.sql': 'CREATE TABLE b (n integer)',
  });
  assert.equal((await run()).length, 2);
  assert.deepEqual(await run(), []);
});

test('runners for two databases on one server wait for each other', async (t) => {
  const { run } = await setUp(t, { '0001-a.sql': 'CREATE TABLE a (n integer); SELECT pg_sleep(0.5)' }, 2);
  const results = await Promise.allSettled([run(0), run(1)]);
  assert.deepEqual(results.map((result) => result.status === 'fulfilled' ? 'applied' : String(result.reason)), ['applied', 'applied']);
});

test('losing the connection in the middle of a file changes nothing, and the next run works', async (t) => {
  const { admin, names, run, tables } = await setUp(t, { '0001-a.sql': 'CREATE TABLE a (n integer); SELECT pg_sleep(1)' });
  const failed = assert.rejects(run());
  const deadline = Date.now() + 5000;
  for (let cut = 0; cut === 0; await sleep(10)) {
    if (Date.now() > deadline) throw new Error('gave up waiting for the migration');
    const { rowCount } = await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND wait_event = 'PgSleep'", [names[0]]);
    cut = rowCount ?? 0;
  }
  await failed;
  assert.deepEqual(await tables(), []);
  assert.deepEqual(await run(), ['0001-a.sql']);
});

test('the settings of one file do not change where the next file puts its tables', async (t) => {
  // A new database applies both files in one run. One that already had the first file applies only the second.
  const files = { '0001-a.sql': 'CREATE SCHEMA other; SET search_path = other, public; SET ROLE booking_app', '0002-b.sql': 'CREATE TABLE b (n integer)' };
  const { run, tables } = await setUp(t, files);
  await run();
  assert.deepEqual(await tables(), ['b', 'migrations']);
});

test('a runner that never gets its turn gives up with an error', async (t) => {
  const { names, run, tables } = await setUp(t, { '0001-a.sql': 'CREATE TABLE a (n integer)' });
  const holder = new Client({ connectionString: withDatabase(names[0] ?? '') });
  await holder.connect();
  try {
    await holder.query('SELECT pg_advisory_lock(20261223)'); // The number in migrate.ts. Any database user can take it.
    await assert.rejects(run(0, 200), /lock timeout/);
  } finally {
    await holder.end();
  }
  assert.deepEqual(await tables(), []);
});

test('a setup that fails says why, without showing the row it was about', async (t) => {
  const { names } = await setUp(t, {});
  const url = withDatabase(names[0] ?? '');
  const client = new Client({ connectionString: url });
  await client.connect();
  await client.query('CREATE TABLE migrations (name text, checksum text, applied_at timestamptz DEFAULT now(), CHECK (name IS NULL))');
  await client.end();
  const { code, output } = await runSetup(url);
  assert.equal(code, 1);
  assert.match(output, /23514/); // PostgreSQL's code for a failed CHECK.
  assert.doesNotMatch(output, /Failing row|0001-trains/);
});

test('a failed file is reported without the values that PostgreSQL repeats', async (t) => {
  const { run } = await setUp(t, { '0001-a.sql': "SELECT 'Asha Sharma'::date" });
  await assert.rejects(run(), (error: Error & { cause?: { code?: string } }) => {
    assert.equal(error.message, 'migration 0001-a.sql failed');
    assert.equal(error.cause?.code, '22007'); // Not a date.
    return true;
  });
});

test('a setup whose file fails names the file and says what PostgreSQL refused', async (t) => {
  const { names } = await setUp(t, {});
  const url = withDatabase(names[0] ?? '');
  const client = new Client({ connectionString: url });
  await client.connect();
  await client.query('CREATE TABLE trains (n integer)'); // The first file wants to make this table.
  await client.end();
  const { code, output } = await runSetup(url);
  assert.equal(code, 1);
  assert.match(output, /migration 0001-\S+\.sql failed/);
  assert.match(output, /42P07/); // The table already exists.
});

test('a service that is already in use can be brought up to date: its bookings, open jobs and finished jobs stay as they were', async (t) => {
  const { names, folder, run } = await setUp(t, {});
  const [url, all] = [withDatabase(names[0] ?? ''), path.join(import.meta.dirname, '../../migrations')];
  for (const file of (await readdir(all)).filter((name) => name < '0008')) await copyFile(path.join(all, file), path.join(folder, file));
  await run();
  const owner = new Client({ connectionString: url });
  await owner.connect();
  await owner.query(`
    INSERT INTO trains VALUES ('11111', 'Test'); INSERT INTO stops VALUES ('11111', 0, 'A'), ('11111', 1, 'B'); INSERT INTO runs (train_number, departs_on) VALUES ('11111', '2030-01-01');
    INSERT INTO fares VALUES ('11111', 'SL', 100); INSERT INTO berths (train_number, class, coach, number) SELECT '11111', 'SL', 'S1', n FROM generate_series(1, 3) AS n;
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
      SELECT '11111', r.id, b.id, 0, 1, 'Asha', gen_random_uuid(), 'held', now() + interval '5 minutes' FROM runs r, berths b;
    INSERT INTO payments (id, booking_id, amount_paise) SELECT 'pay' || row_number() OVER (ORDER BY berth_id), id, 100 FROM bookings ORDER BY berth_id LIMIT 2;
    UPDATE bookings k SET status = 'confirmed', payment_id = p.id FROM payments p WHERE p.booking_id = k.id;
    INSERT INTO outbox (kind, booking_id) SELECT 'booking_confirmed', id FROM bookings WHERE status = 'confirmed';
    UPDATE outbox SET done_at = now(), attempts = 1 WHERE booking_id = (SELECT booking_id FROM payments WHERE id = 'pay1');
    UPDATE bookings SET status = 'cancelled' WHERE payment_id = 'pay2';
    INSERT INTO outbox (kind, booking_id, payment_id, attempts) SELECT 'refund', booking_id, id, 12 FROM payments WHERE id = 'pay2'`);
  const everything = async () => (await owner.query<object>(`SELECT (SELECT json_agg(to_jsonb(k) - '{class,waitlist_number}'::text[] ORDER BY id) FROM bookings k) AS bookings,
    (SELECT json_agg(p ORDER BY id) FROM payments p) AS payments, (SELECT json_agg(o ORDER BY id) FROM outbox o) AS jobs`)).rows;
  const before = await everything();

  await migrate(url, PASSWORDS);
  const after = await everything();
  const { rows: added } = await owner.query('SELECT DISTINCT class, waitlist_number FROM bookings');
  await owner.end();
  assert.deepEqual(after, before);
  assert.deepEqual(added, [{ class: 'SL', waitlist_number: null }]);
  const worker = createPool(appDatabase(names[0] ?? '', 'booking_worker'));
  const jobs = [await takeJob(worker, 'refund'), await takeJob(worker, 'message'), await takeJob(worker, 'refund'), await takeJob(worker, 'message')];
  const closed = once(worker, 'remove'); // end() does not wait for its one connection to close, and dropping the database would cut that off with an error.
  await worker.end();
  await closed;
  assert.deepEqual(jobs.map((job) => job && [job.kind, job.paymentId, job.attempts]), [['refund', 'pay2', 13], ['booking_confirmed', null, 1], undefined, undefined]);
});

// PostgreSQL would count by itself as well, but up to a minute later. Until then it takes every train for a tiny one.
test('after the setup, PostgreSQL knows how large the tables are, so that finding a berth is fast from the first buyer on', async (t) => {
  const { names } = await setUp(t, {});
  const name = names[0] ?? '';
  const { code, output } = await runSetup(withDatabase(name), { DEMO_DATA: 'yes' });
  assert.equal(code, 0, output);
  const client = new Client({ connectionString: withDatabase(name) });
  await client.connect();
  const { rows: uncounted } = await client.query("SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND reltuples < 0");
  const { rows: [berths] } = await client.query<{ known: number }>("SELECT reltuples::integer AS known FROM pg_class WHERE oid = 'berths'::regclass");
  await client.end();
  assert.deepEqual(uncounted, []);
  assert.deepEqual(berths, { known: 136 }); // Of the demo train.
});

async function runSetup(url: string, more: object = {}): Promise<{ code: unknown; output: string }> {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../src/setup.ts', import.meta.url))], {
    env: { ...process.env, OWNER_DATABASE_URL: url, APP_DATABASE_PASSWORD: PASSWORDS.booking_app, WORKER_DATABASE_PASSWORD: PASSWORDS.booking_worker, ...more },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const [code] = await once(child, 'close') as unknown[];
  return { code, output };
}
