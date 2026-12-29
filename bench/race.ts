// Many buyers race for the berths of one train, once for each way to handle the race (0013).
// Speed, one minute for each way:   npm run bench
// The ways take turns, in rounds, so that a slow moment of the laptop does not hit only one of them.
// Safety, a million tries each:     npm run bench -- --tries 1000000 --fast-saves
// Only some of the ways:            npm run bench -- rule berth-lock
// What each way does on its own:    npm run bench -- --seconds 10 --without-rule
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpus } from 'node:os';
import { parseArgs } from 'node:util';
import { Client } from 'pg';
import { book, type NewBooking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { DATABASE_SERVER } from '../tests/database-server.ts';
import { strategies } from './strategies.ts';

const DATABASE = 'booking_bench'; // Each way has its own, with its name behind this. They are deleted at the end.
const OWNER = `postgres://booking:local-only@${DATABASE_SERVER}`;
const SERVERS = 4; // Each has a pool of 10 connections, like the real server.
const LANES = SERVERS * 10; // Buyers at the same moment.
const BERTHS = 72;
const BUYERS_PER_RUN = 500; // One run is one train on one day. When its buyers are done, all move on to the next.
const RUNS = 4000; // Enough for two million buyers.
const STATIONS = ['A', 'B', 'C', 'D', 'E', 'F'];

type Way = keyof typeof strategies;
const names = Object.keys(strategies) as Way[];
const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: 'string', default: '60' },
    tries: { type: 'string' }, // Instead of a time. A buyer who loses a race tries more than once.
    'fast-saves': { type: 'boolean', default: false }, // Do not wait for the disk. More races per second, but not a fair speed.
    'without-rule': { type: 'boolean', default: false },
  },
});
const chosen = names.filter((name) => positionals.length === 0 || positionals.includes(name));
if (chosen.length < positionals.length) throw new Error(`choose from ${names.join(', ')}`);
const maxTries = options.tries === undefined ? Infinity : Number(options.tries);
const ROUNDS = options.tries === undefined ? 6 : 1;
const maxSeconds = options.tries === undefined ? Number(options.seconds) / ROUNDS : Infinity; // In one round.

async function asOwner<T>(database: string, work: (owner: Client) => Promise<T>): Promise<T> {
  const owner = new Client({ connectionString: `${OWNER}/${database}` });
  await owner.connect();
  try {
    return await work(owner);
  } finally {
    await owner.end();
  }
}

async function prepare({ way, database }: RaceRecord): Promise<void> {
  await asOwner('postgres', async (owner) => {
    await owner.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await owner.query(`CREATE DATABASE ${database}`);
    if (options['fast-saves']) await owner.query(`ALTER DATABASE ${database} SET synchronous_commit = off`);
  });
  await migrate(`${OWNER}/${database}`, { booking_app: 'local-only-app', booking_worker: 'local-only-worker' });
  await asOwner(database, async (owner) => {
    await owner.query("INSERT INTO trains VALUES ('10000', 'Bench Express')");
    await owner.query(`INSERT INTO stops SELECT '10000', position - 1, station
      FROM unnest($1::text[]) WITH ORDINALITY AS s (station, position)`, [STATIONS]);
    await owner.query("INSERT INTO fares VALUES ('10000', 'SL', 15000)");
    await owner.query("INSERT INTO berths (train_number, class, coach, number) SELECT '10000', 'SL', 'S1', n FROM generate_series(1, $1::integer) n", [BERTHS]);
    await owner.query("INSERT INTO runs (train_number, departs_on) SELECT '10000', date '2030-01-01' + n FROM generate_series(0, $1::integer - 1) n", [RUNS]);
    const { setup }: { setup?: string } = strategies[way];
    if (setup) await owner.query(setup);
    if (options['without-rule']) { // Keep an index of the same kind, or every search would read the whole table.
      await owner.query(`ALTER TABLE bookings DROP CONSTRAINT no_berth_sold_twice;
        CREATE INDEX ON bookings USING gist (run_id, berth_id, segments) WHERE (status IN ('held', 'confirmed'))`);
    }
    await owner.query('ANALYZE');
  });
}

/** What buyer number n wants. The same for every way, so that all of them run the same race. */
function wish(n: number): NewBooking {
  const random = Math.imul(n + 1, 0x9E3779B1) >>> 8; // Spreads neighbouring numbers over all journeys.
  const from = random % (STATIONS.length - 1);
  const to = from + 1 + (random >>> 8) % (STATIONS.length - 1 - from);
  const day = new Date(Date.UTC(2030, 0, 1 + Math.floor(n / BUYERS_PER_RUN)));
  return {
    train: '10000', date: day.toISOString().slice(0, 10), class: 'SL',
    from: STATIONS[from] ?? '', to: STATIONS[to] ?? '', passengerName: 'Asha',
  };
}

/** Everything that happened to one way, in all its rounds. */
function newRecord(way: Way) {
  return {
    way,
    database: `${DATABASE}_${way.replace('-', '_')}`,
    counts: { sold: 0, sold_out: 0, just_sold: 0, failed: 0 },
    errors: new Map<string, number>(),
    times: [] as number[],
    speeds: [] as number[], // Buyers per second, one for each round.
    seconds: 0,
    tries: 0,
    next: 0, // The number of the next buyer. A new round goes on where the last one stopped.
  };
}
type RaceRecord = ReturnType<typeof newRecord>;

async function playRound(record: RaceRecord): Promise<void> {
  const { way, counts, errors, times } = record;
  const pools = Array.from({ length: SERVERS }, () => createPool(`${OWNER}/${record.database}`));
  // Before the clock starts: finish the disk work of the round before, and open every connection.
  await asOwner(record.database, (owner) => owner.query('CHECKPOINT')); // On a busy disk, longer than the pools allow.
  await Promise.all(pools.flatMap((pool) => Array.from({ length: 10 }, () => pool.query('SELECT pg_sleep(0.1)'))));
  const firstBuyer = record.next;
  const start = performance.now();
  await Promise.all(Array.from({ length: LANES }, async (_, lane) => {
    const pool = pools[lane % SERVERS];
    if (!pool) return;
    while (record.tries < maxTries && performance.now() - start < maxSeconds * 1000) {
      const n = record.next;
      record.next += 1;
      const began = performance.now();
      try {
        const result = await book(pool, wish(n), randomUUID(), {
          tryOnce: (...rest) => {
            record.tries += 1;
            return strategies[way].tryOnce(...rest);
          },
        });
        if (typeof result === 'object') counts.sold += 1;
        else if (result === 'sold_out' || result === 'just_sold') counts[result] += 1;
        else throw new Error(`unexpected answer: ${result}`);
      } catch (error) {
        counts.failed += 1;
        const reason = String(error);
        errors.set(reason, (errors.get(reason) ?? 0) + 1);
      }
      times.push(performance.now() - began);
    }
  }));
  const seconds = (performance.now() - start) / 1000;
  record.seconds += seconds;
  record.speeds.push((record.next - firstBuyer) / seconds);
  await Promise.all(pools.map((pool) => pool.end()));
}

/**
 * Prints one line of the table. A try that finds nothing free ("sold out") does not go for a berth. Returns true when nobody shares
 * a berth, nothing failed, and the answers match the database.
 */
async function report({ way, database, counts, errors, times, speeds, seconds, tries, next }: RaceRecord): Promise<boolean> {
  times.sort((a, b) => a - b);
  const slowest = (share: number) => (times[Math.ceil(times.length * share) - 1] ?? NaN).toFixed(0);
  // Compares the stops itself, without the rule, its index or its range type.
  const check = await asOwner(database, async (owner) => (await owner.query<{ sold: number; twice: number }>(`
    SELECT (SELECT count(*)::integer FROM bookings) AS sold, (
      SELECT count(*)::integer FROM bookings a JOIN bookings b
        ON a.run_id = b.run_id AND a.berth_id = b.berth_id AND a.id < b.id AND a.from_stop < b.to_stop AND b.from_stop < a.to_stop
    ) AS twice`)).rows[0]);
  const answersMatch = check?.sold === counts.sold;
  if (!answersMatch) console.error(`${way}: ${check?.sold} bookings saved, but ${counts.sold} buyers were told so`);
  for (const [reason, count] of errors) console.error(`${way}: ${count} x ${reason}`);
  console.log(`| ${[
    way, seconds.toFixed(0), next, (next / seconds).toFixed(0), `${Math.min(...speeds).toFixed(0)} to ${Math.max(...speeds).toFixed(0)}`,
    (counts.sold / seconds).toFixed(0), slowest(0.5), slowest(0.99), slowest(1), counts.sold, counts.sold_out, counts.just_sold, counts.failed,
    tries, tries - counts.sold_out, (tries / next).toFixed(1), check?.twice,
  ].join(' | ')} |`);
  return check?.twice === 0 && counts.failed === 0 && answersMatch;
}

/** What Docker allows the database right now (compose.yaml), because the numbers depend on it. */
function databaseLimits(): string {
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const [cpu, memory] = docker('inspect', '--format', '{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}', docker('compose', 'ps', '--quiet', 'db')).split(' ').map(Number);
  return `${cpu ? cpu / 1e9 : 'all'} CPUs and ${memory ? `${memory / 2 ** 20} MB of` : 'all'} memory`;
}

console.log(`${new Date().toISOString()}, ${cpus()[0]?.model}, ${LANES} buyers at once, ${options['without-rule'] ? 'WITHOUT' : 'with'} the rule in the database, `
  + `${options['fast-saves'] ? 'NOT waiting' : 'waiting'} for the disk, rounds: ${ROUNDS}`);
console.log(`The database may use ${databaseLimits()}.`);
console.log('Times are in milliseconds, from the request to the final answer.\n');
console.log('| Way | Seconds | Buyers answered | Answered per second | In its slowest and fastest round | Berths sold per second | Middle time | Slowest 1% from | Slowest | Sold | Sold out | Try again | Failed | Tries | Went for a berth | Tries per buyer | Clashing sales |');
console.log(`|${'---|'.repeat(17)}`);
await asOwner('postgres', async (owner) => {
  // Two benchmarks at once would delete each other's databases, and slow each other down. The number is any fixed one.
  const { rows } = await owner.query<{ free: boolean }>('SELECT pg_try_advisory_lock(20261227) AS free');
  if (!rows[0]?.free) throw new Error('another benchmark is running');
  const records = chosen.map(newRecord);
  for (const record of records) await prepare(record);
  for (let round = 0; round < ROUNDS; round += 1) {
    // Every round starts with another way, so that none always follows the same one.
    for (let turn = 0; turn < records.length; turn += 1) {
      const record = records[(round + turn) % records.length];
      if (record) await playRound(record);
    }
  }
  for (const record of records) if (!await report(record)) process.exitCode = 1;
  for (const { database } of records) await owner.query(`DROP DATABASE ${database} WITH (FORCE)`);
});
console.log(`\nFinished at ${new Date().toISOString()}.`);
