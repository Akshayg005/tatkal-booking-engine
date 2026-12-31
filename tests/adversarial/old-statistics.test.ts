// PostgreSQL plans with what it last counted. In a rush that was before the rush: it then takes the index of all holds, of everybody in line or of all open jobs
// for almost empty, and reads all of it to find one row by its id. So these tests count rows that were read, with statistics from before.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test, type TestContext } from 'node:test';
import type { Pool } from 'pg';
import { book, cancelBooking } from '../../src/bookings.ts';
import { createPool } from '../../src/db.ts';
import { expireHolds, finishJob, takeJob } from '../../src/jobs.ts';
import { migrate } from '../../src/migrate.ts';
import { recordPayment } from '../../src/payments.ts';
import { findSoldOut } from '../../src/sold-out.ts';
import { PASSWORDS, appDatabase, withDatabase } from '../helpers.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';

const DATABASE = 'booking_test_statistics';
const EACH = 4_000; // Holds, sold berths, people in line and open jobs of other trains.
const FEW = 200; // Every step below needs a handful of rows.
const drop = () => asOwner((owner) => owner.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`), 'postgres');

before(async () => {
  await drop();
  await asOwner((owner) => owner.query(`CREATE DATABASE ${DATABASE}`), 'postgres');
  await migrate(withDatabase(DATABASE), PASSWORDS);
  await asOwner(async (owner) => {
    await owner.query('CREATE SEQUENCE test_trains');
    await owner.query('ALTER TABLE bookings SET (autovacuum_enabled = false); ALTER TABLE outbox SET (autovacuum_enabled = false)'); // Nobody else counts.
    await owner.query("INSERT INTO trains SELECT (90000 + i)::text, 'Test Express' FROM generate_series(1, 500) i");
    await owner.query("INSERT INTO stops SELECT number, i, chr(65 + i) FROM trains, generate_series(0, 1) i WHERE number LIKE '9%'");
    await owner.query("INSERT INTO runs (train_number, departs_on) SELECT number, $1 FROM trains WHERE number LIKE '9%'", [DATE]);
    await owner.query("INSERT INTO fares SELECT number, 'SL', 15000 FROM trains WHERE number LIKE '9%'");
    await owner.query("INSERT INTO berths (train_number, class, coach, number) SELECT number, 'SL', 'S1', n FROM trains, generate_series(1, 20) n WHERE number LIKE '9%'");
    await owner.query('SET session_replication_role = replica'); // No trigger runs, so that thousands of rows take no time.
    const bookings = (status: string, berths: string, holdEnds: string) => owner.query(`
      INSERT INTO bookings (train_number, run_id, class, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at, fare_paise)
      SELECT r.train_number, r.id, 'SL', b.id, 0, 1, 'other', gen_random_uuid(), '${status}', ${holdEnds}, 15000
      FROM runs r JOIN berths b USING (train_number) WHERE r.train_number LIKE '9%' AND b.number ${berths}`);
    const jobs = (done: string) => owner.query(`
      INSERT INTO outbox (kind, booking_id, next_try_at, done_at) SELECT 'booking_confirmed', id, now() + interval '1 hour', ${done} FROM bookings LIMIT ${EACH}`);
    await bookings('expired', '<= 10', 'now()');
    await jobs('now()');
    await owner.query('ANALYZE');
    await bookings('held', '<= 8', "now() + interval '30 minutes'");
    await bookings('confirmed', 'BETWEEN 9 AND 16', 'NULL');
    await jobs('NULL');
    await owner.query(`
      INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status, waitlist_number, fare_paise)
      SELECT r.train_number, r.id, 'SL', 0, 1, 'other', gen_random_uuid(), 'waiting', nextval('waitlist_numbers'), 15000
      FROM runs r, generate_series(1, 8) WHERE r.train_number LIKE '9%'`);
  }, DATABASE);
});
after(drop);

function openPool(t: TestContext, user: keyof typeof PASSWORDS = 'booking_app'): Pool {
  const pool = createPool(appDatabase(DATABASE, user), { max: 1, statement: 10_000 }); // One connection, so that it is the one whose reads we ask for.
  t.after(() => pool.end());
  return pool;
}

/** How many entries of any index, and rows without an index, this step read. */
async function countReads(pool: Pool, step: () => Promise<unknown>, tables = ['bookings', 'outbox']): Promise<number> {
  const read = async () => {
    await pool.query('SELECT pg_stat_force_next_flush()');
    return asOwner(async (owner) => {
      const { rows } = await owner.query<{ read: number }>(`
        SELECT ((SELECT sum(idx_tup_read) FROM pg_stat_user_indexes WHERE relname = ANY ($1))
          + (SELECT sum(seq_tup_read) FROM pg_stat_user_tables WHERE relname = ANY ($1)))::integer AS read`, [tables]);
      return rows[0]?.read ?? NaN;
    }, DATABASE);
  };
  const start = await read();
  await step();
  return await read() - start;
}

async function hold(pool: Pool, train: string, options: { waitlist?: boolean; holdSeconds?: number } = {}): Promise<string> {
  const { waitlist = false, holdSeconds } = options;
  const answer = await book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha', waitlist }, randomUUID(), { holdSeconds, line: pool });
  assert.ok(typeof answer === 'object');
  return answer.id;
}

test('with statistics from before the rush, each step still reads only the rows that it needs', async (t) => {
  const [app, worker] = [openPool(t), openPool(t, 'booking_worker')];
  const train = await addTrain({ stations: ['A', 'B'], berths: 2 }, DATABASE);
  const reads: Record<string, number> = {};
  const over = await hold(app, train, { holdSeconds: 0 });
  const paid = await hold(app, train);
  const first = await hold(app, train, { waitlist: true });
  const second = await hold(app, train, { waitlist: true });
  const pay = (paymentId: string, bookingId: string) => recordPayment(app, { paymentId, bookingId, amountPaise: 15_000 });
  const statusOf = async (id: string) => (await app.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [id])).rows[0]?.status;

  reads['confirm a hold'] = await countReads(app, async () => assert.equal(await pay('in-time', paid), 'confirmed'));
  reads['end a hold and give the berth to the line'] = await countReads(worker, () => expireHolds(worker));
  assert.deepEqual([await statusOf(over), await statusOf(first)], ['expired', 'held']);
  reads['refund a late payment'] = await countReads(app, async () => assert.equal(await pay('late', over), 'refund'));
  reads['cancel and give the berth to the line'] = await countReads(app, () => cancelBooking(app, paid));
  assert.deepEqual([await statusOf(paid), await statusOf(second)], ['cancelled', 'held']);
  let job: Awaited<ReturnType<typeof takeJob>>;
  reads['take a refund'] = await countReads(worker, async () => { job = await takeJob(worker, 'refund'); });
  assert.ok(job);
  const { id } = job;
  reads['finish a job'] = await countReads(worker, () => finishJob(worker, id));

  t.diagnostic(JSON.stringify(reads));
  assert.deepEqual(Object.entries(reads).filter(([, read]) => !(read <= FEW)), []);
});

test('SEC-050: the search for "sold out" reads the bookings and berths of a long train once, and not once for each journey', async (t) => {
  const pool = openPool(t);
  const stations = Array.from({ length: 40 }, (_, i) => String.fromCharCode(65 + Math.floor(i / 26), 65 + i % 26));
  const train = await addTrain({ stations, berths: 20 }, DATABASE);
  const runId = await asOwner(async (owner) => {
    const { rows: [run] } = await owner.query<{ id: number }>('SELECT id FROM runs WHERE train_number = $1', [train]);
    await owner.query(`
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
      SELECT $1, $2, b.id, stop, stop + 1, 'other', gen_random_uuid(), 'held', now() + interval '30 minutes'
      FROM berths b, generate_series(0, 38) AS stop WHERE b.train_number = $1 AND (b.number, stop) <> (20, 7)`, [train, run?.id]);
    return run?.id ?? 0;
  }, DATABASE);
  const places = stations.flatMap((_, fromStop) => stations.map((_name, toStop) => ({ runId, train, class: 'SL', fromStop, toStop }))).filter(({ fromStop, toStop }) => fromStop < toStop);
  for (const [table, rows] of [['bookings', 20 * 39 - 1], ['berths', 20]] as const) {
    let soldOut: boolean[] = [];
    const read = await countReads(pool, async () => { soldOut = await findSoldOut(pool, places); }, [table]);
    t.diagnostic(`${read} ${table} read for ${places.length} journeys on a run with ${rows}`);
    assert.deepEqual(places.filter((_, i) => soldOut[i] === false).map(({ fromStop, toStop }) => [fromStop, toStop]), [[7, 8]]);
    assert.ok(read <= 2 * rows, `${read} ${table}`);
  }
});

test('a freed berth goes to the first in line whose journey fits, without reading the thousands in front who do not fit', async (t) => {
  const [app, worker] = [openPool(t), openPool(t, 'booking_worker')];
  for (const statistics of ['old', 'fresh'] as const) { // The last test, because the fresh ones stay.
    const train = await addTrain({ stations: ['A', 'B', 'C'], berths: 1 }, DATABASE);
    await hold(app, train, { holdSeconds: 0 });
    await asOwner(async (owner) => {
      await owner.query('SET session_replication_role = replica');
      await owner.query(`
        INSERT INTO bookings (train_number, run_id, class, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, fare_paise)
        SELECT r.train_number, r.id, 'SL', b.id, 1, 2, 'paid', gen_random_uuid(), 'confirmed', 15000 FROM runs r JOIN berths b USING (train_number) WHERE r.train_number = $1`, [train]);
      await owner.query(`
        INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status, waitlist_number, fare_paise)
        SELECT r.train_number, r.id, 'SL', 0, CASE WHEN i > ${EACH} THEN 1 ELSE 2 END, CASE WHEN i > ${EACH} THEN 'fits' ELSE 'waits' END, gen_random_uuid(), 'waiting', nextval('waitlist_numbers'), 15000
        FROM generate_series(1, ${EACH} + 2) i, runs r WHERE r.train_number = $1 ORDER BY i`, [train]); // The first want the whole trip, and nobody can have that.
      if (statistics === 'fresh') await owner.query('ANALYZE');
    }, DATABASE);
    const read = await countReads(worker, () => expireHolds(worker));
    t.diagnostic(`${statistics} statistics: ${read} rows read, with ${EACH + 2} people in line`);
    const { rows } = await app.query<{ name: string; status: string; count: number; first: boolean }>(`
      SELECT passenger_name AS name, status, count(*)::integer, min(waitlist_number) = (SELECT min(waitlist_number) FROM bookings WHERE train_number = $1 AND passenger_name = 'fits') AS first
      FROM bookings WHERE train_number = $1 AND passenger_name IN ('fits', 'waits') GROUP BY 1, 2 ORDER BY 1, 2`, [train]);
    assert.deepEqual(rows, [{ name: 'fits', status: 'held', count: 1, first: true }, { name: 'fits', status: 'waiting', count: 1, first: false }, { name: 'waits', status: 'waiting', count: EACH, first: false }]);
    assert.ok(read <= FEW, `${read} rows read with ${statistics} statistics`);
  }
});
