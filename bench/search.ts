// The search for a berth on a full train with 600,000 cancelled bookings, while seven other trains are full (0024, SEC-043).
//   npm run bench:search
// Compares the search as it is now, the same one without its index (migration 0016), and the one from before that index, asked by one and by eight at once,
// once for the whole journey and once for random parts of it. How PostgreSQL plans the search depends on that.
// Runs in a PostgreSQL container of its own, with the limits of compose.yaml, which is removed afterwards. Takes about six minutes.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, type ClientBase, type PoolClient } from 'pg';
import { tryToBook } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';

const [BERTHS, PARTS, CANCELLED_TIMES] = [576, 9, 116]; // On the popular train: every part of every berth is held once, and was cancelled 116 times.
const [OTHERS, OTHER_BERTHS, OTHER_PARTS] = [7, 1_440, 60];
const [ROUNDS, SECONDS] = [3, 5];
const NAME = `tatkal-search-${process.pid}`;
const WANTED = { train: '10000', date: '2030-01-01', class: 'SL', from: 'AA', to: 'AB', passengerName: 'Asha' };
type Journeys = 'whole' | 'random';
const PASSWORDS = { booking_app: 'only-for-search-app', booking_worker: 'only-for-search-worker' };
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

/** The search from before migration 0016: the same, without the key of the index. */
function withoutKey(client: PoolClient): ClientBase {
  const query = (text: string, values: unknown[]) => {
    const old = text.replaceAll(/ AND CASE WHEN k\.status IN \('held', 'confirmed'\) THEN k\.run_id END = \S+/g, '');
    if (old === text) throw new Error('the search no longer has the key that this benchmark leaves out');
    return client.query(old, values);
  };
  return { query } as unknown as ClientBase;
}

const INDEX = /CREATE INDEX taken_by_run [^;]+;/.exec(readFileSync(path.join(import.meta.dirname, '../migrations/0016-taken-by-run.sql'), 'utf8'))?.[0];
if (!INDEX) throw new Error('migration 0016 has no index taken_by_run');
const ways = [
  { name: 'as it is now', index: true, client: (client: PoolClient): ClientBase => client },
  { name: 'the same, without the index', index: false, client: (client: PoolClient): ClientBase => client },
  { name: 'as it was before the index', index: false, client: withoutKey },
];

async function fill(owner: Client): Promise<void> {
  await owner.query('SET session_replication_role = replica'); // Without the triggers, which would also look for somebody in line at every cancellation.
  await owner.query('ALTER TABLE bookings SET (autovacuum_enabled = off)'); // So that it is counted when we say so.
  await owner.query("INSERT INTO trains SELECT (10000 + i)::text, 'Search Express' FROM generate_series(0, $1::integer) i", [OTHERS]);
  await owner.query("INSERT INTO stops SELECT number, i, chr(65 + i / 26) || chr(65 + i % 26) FROM trains, generate_series(0, $1::integer) i", [OTHER_PARTS]);
  await owner.query("INSERT INTO runs (train_number, departs_on) SELECT number, '2030-01-01' FROM trains");
  await owner.query("INSERT INTO fares SELECT number, 'SL', 100 FROM trains");
  await owner.query(`INSERT INTO berths (train_number, class, coach, number) SELECT number, 'SL', 'S1', i FROM trains, generate_series(1, $1::integer) i
    WHERE number <> '10000' OR i <= $2`, [OTHER_BERTHS, BERTHS]);
  const hold = (trains: string, parts: number) => owner.query(`
    INSERT INTO bookings (train_number, run_id, class, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at, fare_paise)
    SELECT r.train_number, r.id, 'SL', b.id, part, part + 1, 'Asha', gen_random_uuid(), 'held', now() + interval '1 day', 100
    FROM generate_series(0, $1::integer - 1) part, runs r JOIN berths b USING (train_number) WHERE ${trains}`, [parts]);
  await hold("r.train_number <> '10000'", OTHER_PARTS);
  for (let times = 0; times < CANCELLED_TIMES; times += 1) { // Held first and then cancelled, as in real life. Each one leaves dead entries in the indexes.
    await hold("r.train_number = '10000'", PARTS);
    await owner.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE status = 'held' AND run_id = (SELECT id FROM runs WHERE train_number = '10000')");
  }
  await hold("r.train_number = '10000'", PARTS);
  await owner.query('SET session_replication_role = origin');
}

console.log(`Starting PostgreSQL. If you stop this run with Ctrl+C, remove it with: docker rm --force --volumes ${NAME}`);
const image = /image: (postgres:\S+)/.exec(readFileSync(path.join(import.meta.dirname, '../compose.yaml'), 'utf8'))?.[1];
if (!image) throw new Error('compose.yaml names no image for PostgreSQL');
docker('create', '--name', NAME, '--cpus', '2', '--memory', '1g', '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_USER=booking', '--env', 'POSTGRES_PASSWORD=only-for-search', '--env', 'POSTGRES_DB=booking', image);
try {
  docker('start', NAME);
  const at = (user: string) => `postgres://${user}@${docker('port', NAME, '5432')}/booking`;
  const ownerUrl = at('booking:only-for-search');
  for (let inARow = 0, tries = 0; inARow < 3; await sleep(1_000)) { // The image starts PostgreSQL twice.
    const client = new Client({ connectionString: ownerUrl, connectionTimeoutMillis: 2_000 });
    client.on('error', () => { /* Seen below, as a connection that fails. */ });
    try { await client.connect(); inARow += 1; } catch (error) { inARow = 0; if ((tries += 1) > 60) throw error; }
    await client.end().catch(() => undefined);
  }
  await migrate(ownerUrl, PASSWORDS);
  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  await fill(owner);
  const { rows: [run] } = await owner.query<{ id: number; all: number }>("SELECT id, (SELECT count(*) FROM bookings)::integer AS all FROM runs WHERE train_number = '10000'");
  if (!run) throw new Error('the popular train has no run');
  console.log(`${run.all} bookings. On the popular train ${BERTHS * PARTS * CANCELLED_TIMES} are cancelled and ${BERTHS * PARTS} held, and on the other ${OTHERS} trains ${OTHERS * OTHER_BERTHS * OTHER_PARTS} are held.`);

  const { rows: [size] } = await owner.query<{ size: string }>("SELECT pg_size_pretty(pg_relation_size('no_berth_sold_twice')) AS size");
  console.log(`The index of the rule against double sales, which the search used before, has ${size?.size}.`);

  const pool = createPool(at(`booking_app:${PASSWORDS.booking_app}`), { max: 8, wait: 500, statement: 1_000, lock: 200 }); // The limits of a sale (0024).
  const ask = async (journeys: Journeys, askers: number, seconds: number, as: (client: PoolClient) => ClientBase) => {
    const took: number[] = [];
    let overLimit = 0;
    const end = performance.now() + seconds * 1_000;
    await Promise.all(Array.from({ length: askers }, async () => {
      const client = await pool.connect();
      while (performance.now() < end) {
        const fromStop = journeys === 'whole' ? 0 : Math.floor(Math.random() * PARTS);
        const toStop = journeys === 'whole' ? PARTS : fromStop + 1 + Math.floor(Math.random() * (PARTS - fromStop));
        const start = performance.now();
        try {
          const answer = await tryToBook(as(client), { runId: run.id, fromStop, toStop }, WANTED, randomUUID(), 'first', 60);
          if (answer !== 'sold_out') throw new Error('found a free berth on a full train');
          took.push(performance.now() - start);
        } catch (error) {
          if ((error as { code?: string }).code !== '57014') throw error; // PostgreSQL ended it after a second.
          overLimit += 1;
        }
      }
      client.release();
    }));
    return { took, overLimit };
  };

  /** Prepares the index for one way, and has PostgreSQL count the tables. */
  const prepare = async (way: (typeof ways)[number]) => {
    await owner.query('DROP INDEX IF EXISTS taken_by_run');
    if (way.index) await owner.query(INDEX);
    await owner.query('ANALYZE bookings, berths, runs');
  };
  /** What PostgreSQL thinks that the list of the taken berths costs, for the whole journey: the way that it chooses, and reading the whole table. */
  const showPrices = async (table: string) => {
    const prices = [];
    for (const way of ways) {
      await prepare(way);
      let caught: { text: string; values: unknown[] } | undefined; // The real statement, caught on its way to the database.
      const listener = { query: (text: string, values: unknown[]) => { caught = { text, values }; return Promise.resolve({ rows: [{ reused: true }] }); } };
      await tryToBook(way.client(listener as unknown as PoolClient), { runId: run.id, fromStop: 0, toStop: PARTS }, WANTED, randomUUID(), 'first', 60);
      if (!caught) throw new Error('the search asked nothing');
      const client = await pool.connect();
      const plans = [];
      for (const indexes of ['on', 'off']) {
        for (const kind of ['indexscan', 'bitmapscan', 'indexonlyscan']) await client.query(`SET enable_${kind} = ${indexes}`);
        const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${caught.text}`, caught.values);
        const list = rows.map((row) => row['QUERY PLAN']).find((line) => / on bookings k/.test(line)) ?? '';
        plans.push({ kind: /->\s+(\S+ \S+(?: \S+)?) (?:using|on)/.exec(list)?.[1], price: Math.round(Number(/\.\.([\d.]+) rows/.exec(list)?.[1])), rows: Number(/rows=(\d+)/.exec(list)?.[1]) });
      }
      client.release(true); // With its settings.
      prices.push({ table, search: way.name, 'taken parts expected': plans[0]?.rows, chooses: plans[0]?.kind, price: plans[0]?.price, 'whole table': plans[1]?.price });
    }
    console.table(prices);
  };
  await showPrices('not cleaned yet');
  await owner.query('VACUUM bookings'); // As autovacuum does sooner or later.
  await showPrices('cleaned');

  const results = (['whole', 'random'] as const).flatMap((journeys) => ways.flatMap((way) => [1, 8].map((askers) => ({ journeys, way, askers, took: [] as number[], overLimit: 0 }))));
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const way of ways) {
      await prepare(way);
      await ask('random', 8, 2, way.client); // To warm up.
      for (const result of results.filter((each) => each.way === way)) {
        const { took, overLimit } = await ask(result.journeys, result.askers, SECONDS, way.client);
        result.took.push(...took);
        result.overLimit += overLimit;
      }
    }
  }
  console.table(results.map(({ journeys, way, askers, took, overLimit }) => {
    took.sort((a, b) => a - b);
    const at = (share: number) => Number(took[Math.ceil(took.length * share) - 1]?.toFixed(1));
    return { journeys, search: way.name, 'at once': askers, 'finished a second': Number((took.length / (ROUNDS * SECONDS)).toFixed(1)), 'half, ms': at(0.5), '99%, ms': at(0.99), 'ended after 1 s': overLimit };
  }));
  await pool.end();
  await owner.end();
} finally {
  docker('rm', '--force', '--volumes', NAME);
}
