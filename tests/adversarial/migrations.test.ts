// Claim: new migration files apply completely or not at all, and one runner works at a time (0011).
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';
import { migrate } from '../../src/migrate.ts';
import { APP_PASSWORD, withDatabase } from '../helpers.ts';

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
  return { admin, names, tables, run: (database = 0) => migrate(withDatabase(names[database] ?? ''), APP_PASSWORD, folder) };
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
