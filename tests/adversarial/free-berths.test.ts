// The two searches for a free berth, tried alone: that of the server, and that of the rule that nobody joins the line while a berth is free (0020).
// They find the right berth, and do little work, whatever PostgreSQL believes about the table.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import * as fc from 'fast-check';
import type { Client, ClientBase } from 'pg';
import { tryToBook } from '../../src/bookings.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';

const STATIONS = ['A', 'B', 'C', 'D', 'E', 'F'];
const PARTS = STATIONS.length - 1;
const KEEPS_A_BERTH = ['held', 'confirmed'];
interface Sale { berth: number; from: number; to: number; status: string; otherDay: boolean }
interface Runs { train: string; today: number; tomorrow: number }

const journey = fc.integer({ min: 0, max: PARTS - 1 }).chain((from) => fc.integer({ min: from + 1, max: PARTS }).map((to) => ({ from, to })));

/** Two days of one train, so that a berth sold for one day must stay free on the other. */
async function addRuns(owner: Client, berths: number): Promise<Runs> {
  const train = await addTrain({ stations: STATIONS, berths });
  await owner.query("INSERT INTO berths (train_number, class, coach, number) VALUES ($1, '3A', 'B1', 1)", [train]); // Always free, but in another class.
  const { rows } = await owner.query<{ id: number }>('INSERT INTO runs (train_number, departs_on) VALUES ($1, $2::date + 1) RETURNING id', [train, DATE]);
  const { rows: first } = await owner.query<{ id: number }>('SELECT id FROM runs WHERE train_number = $1 AND departs_on = $2', [train, DATE]);
  return { train, today: first[0]?.id ?? NaN, tomorrow: rows[0]?.id ?? NaN };
}

/** Writes bookings as they would be after many sales, without the triggers, so that any mixture is possible. */
async function plant(owner: Client, { train, today, tomorrow }: Runs, sales: Sale[]): Promise<void> {
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query(`
    INSERT INTO bookings (train_number, run_id, class, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at, waitlist_number, cancelled_at, fare_paise)
    SELECT $1, CASE WHEN s."otherDay" THEN $3::integer ELSE $2::integer END, 'SL', CASE WHEN s.status <> 'waiting' THEN b.id END, s."from", s."to", 'other', gen_random_uuid(), s.status,
      CASE WHEN s.status IN ('held', 'expired') THEN now() END, CASE WHEN s.status = 'waiting' THEN nextval('waitlist_numbers') END, CASE WHEN s.status = 'cancelled' THEN now() END, 15000
    FROM jsonb_to_recordset($4::jsonb) AS s (berth integer, "from" integer, "to" integer, status text, "otherDay" boolean)
    JOIN berths b ON b.train_number = $1 AND b.class = 'SL' AND b.number = s.berth`, [train, today, tomorrow, JSON.stringify(sales)]);
  await owner.query('SET LOCAL session_replication_role = origin');
}

const BERTHS = 576;
/** Each part of each berth is sold by itself. */
const fullTrain = Array.from({ length: BERTHS * PARTS }, (_, i): Sale => ({ berth: i % BERTHS + 1, from: Math.floor(i / BERTHS), to: Math.floor(i / BERTHS) + 1, status: 'confirmed', otherDay: false }));

const search = (database: ClientBase, { train, today }: Runs, from: number, to: number, choice: 'first' | 'random') => tryToBook(database, { runId: today, fromStop: from, toStop: to },
  { train, date: DATE, class: 'SL', from: STATIONS[from] ?? '', to: STATIONS[to] ?? '', passengerName: 'Asha' }, randomUUID(), choice, 300);

/** Asks for a place in line, as the server does. The table refuses it if a berth is free. */
async function join(owner: Client, { train, today }: Runs, from: number, to: number, berthClass = 'SL'): Promise<boolean> {
  const { rowCount } = await owner.query(`INSERT INTO public.bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status)
    VALUES ($1, $2, $5, $3, $4, 'Asha', gen_random_uuid(), 'waiting')`, [train, today, from, to, berthClass]);
  return rowCount === 1;
}

test('it finds the first berth that is free, or any free one, exactly as a slow search by hand does', async (t) => {
  const FEW = 3; // Few, so that "sold out" comes up often too.
  const sale = fc.record({ berth: fc.integer({ min: 1, max: FEW }), journey, status: fc.constantFrom('held', 'confirmed', 'confirmed', 'expired', 'cancelled', 'waiting'), otherDay: fc.nat({ max: 4 }).map((n) => n === 0) })
    .map(({ journey: { from, to }, ...rest }): Sale => ({ ...rest, from, to }));
  const clashes = (a: Sale, b: { from: number; to: number }) => KEEPS_A_BERTH.includes(a.status) && a.from < b.to && b.from < a.to;
  const seen = { free: 0, soldOut: 0 };
  await asOwner(async (owner) => {
    const runs = await addRuns(owner, FEW);
    await fc.assert(fc.asyncProperty(fc.array(sale, { maxLength: 40, size: 'max' }), journey, fc.boolean(), async (tries, { from, to }, counted) => {
      const sales: Sale[] = []; // The database refuses overlapping sales, so they are left out here.
      for (const next of tries) if (!KEEPS_A_BERTH.includes(next.status) || !sales.some((each) => each.berth === next.berth && each.otherDay === next.otherDay && clashes(each, next))) sales.push(next);
      const free = Array.from({ length: FEW }, (_, i) => i + 1).filter((berth) => !sales.some((each) => !each.otherDay && each.berth === berth && clashes(each, { from, to })));
      await owner.query('BEGIN');
      try {
        await plant(owner, runs, sales);
        if (counted) await owner.query('ANALYZE bookings');
        for (const choice of ['first', 'random'] as const) {
          await owner.query('SAVEPOINT before');
          const answer = await search(owner, runs, from, to, choice);
          if (free.length === 0) assert.equal(answer, 'sold_out');
          else {
            const number = typeof answer === 'object' ? answer.berth : undefined;
            assert.ok(number !== undefined, `no berth, although ${free.join(', ')} are free`);
            assert.ok(choice === 'first' ? number === free[0] : free.includes(number), `berth ${number}, but free are ${free.join(', ')}`);
          }
          await owner.query('ROLLBACK TO before');
        }
        assert.equal(await join(owner, runs, from, to), free.length === 0, `${free.length} berths are free, so nobody may join the line if that is not 0, and everybody if it is`);
        assert.equal(await join(owner, runs, from, to, '3A'), false, 'somebody waits for a class with a free berth, because another class is full');
      } finally { await owner.query('ROLLBACK'); }
      seen[free.length === 0 ? 'soldOut' : 'free'] += 1;
    }), { numRuns: 300 });
  });
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.free > 20 && seen.soldOut > 20, `both answers must come up often: ${JSON.stringify(seen)}`);
});

test('the rule for joining the line does as little, also on a connection that has joined many times while the train was emptier', async (t) => {
  await asOwner(async (owner) => {
    const runs = await addRuns(owner, BERTHS);
    const plans = await listenForPlans(owner);
    await owner.query('BEGIN');
    try {
      await owner.query('ANALYZE bookings, berths'); // Nothing is sold on this train yet.
      // PostgreSQL keeps the plan of a statement inside a function for as long as the connection lives, and after five times it may settle on one plan for all.
      for (let i = 0; i < 7; i += 1) assert.equal(await join(owner, runs, 0, PARTS), false);
      await plant(owner, runs, fullTrain.filter(({ berth }) => berth <= BERTHS / 2));
      for (let i = 0; i < 7; i += 1) assert.equal(await join(owner, runs, 0, PARTS), false);
      await plant(owner, runs, fullTrain.filter(({ berth }) => berth > BERTHS / 2));
      for (const statistics of ['old', 'fresh']) {
        if (statistics === 'fresh') await owner.query('ANALYZE bookings, berths');
        const handled = await rowsHandledByJoining(owner, runs, plans);
        t.diagnostic(`${statistics} statistics: ${handled} rows handled at most, in ${plans.length} statements`);
        assert.ok(handled >= BERTHS, 'one of the plans must be that of the rule');
        assert.ok(handled <= 5 * (BERTHS + fullTrain.length), `${handled} rows handled with ${statistics} statistics`);
      }
    } finally { await owner.query('ROLLBACK'); }
  });
});

test('one booking without a berth does not make the whole train look sold out', async () => {
  await asOwner(async (owner) => {
    const runs = await addRuns(owner, 2);
    // The table refuses such a booking. This copy, which only this connection sees, does not.
    await owner.query('CREATE TEMP TABLE bookings (LIKE public.bookings INCLUDING DEFAULTS INCLUDING GENERATED)');
    await owner.query('ALTER TABLE bookings ALTER COLUMN class DROP NOT NULL'); // The triggers that fill it in are not copied.
    await owner.query(`INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status, fare_paise)
      VALUES ($1, $2, 'SL', 0, $3, 'other', gen_random_uuid(), 'confirmed', 15000)`, [runs.train, runs.today, PARTS]);
    assert.notEqual(await search(owner, runs, 0, PARTS, 'first'), 'sold_out');
    assert.equal(await join(owner, runs, 0, PARTS), false, 'somebody joined the line although both berths are free');
  });
});

test('on a full train it looks at each berth and each booking about once, whatever PostgreSQL last counted', async (t) => {
  const rows = BERTHS + BERTHS * PARTS;
  await asOwner(async (owner) => {
    const runs = await addRuns(owner, BERTHS);
    await owner.query('BEGIN');
    try {
      await owner.query('ANALYZE bookings, berths'); // Nothing is sold on this train yet.
      await plant(owner, runs, fullTrain);
      for (const statistics of ['old', 'fresh']) {
        if (statistics === 'fresh') await owner.query('ANALYZE bookings, berths');
        const handled = rowsHandled(await planOfSearch(owner, runs));
        t.diagnostic(`${statistics} statistics: ${handled} rows handled, for ${rows} berths and bookings`);
        assert.ok(handled >= BERTHS, 'the plan must be that of the search');
        assert.ok(handled <= 5 * rows, `${handled} rows handled with ${statistics} statistics`);
      }
    } finally { await owner.query('ROLLBACK'); }
  });
});

test('many cancelled bookings on this run, beside other full trains, make neither the search nor the first join of a connection read them all', async (t) => {
  const others = 30_000; // With only the cancelled bookings, or only the other trains, PostgreSQL expects about the right number (0024).
  await asOwner(async (owner) => {
    const [runs, full] = [await addRuns(owner, BERTHS), await addRuns(owner, others / PARTS)];
    const plans = await listenForPlans(owner);
    await owner.query('BEGIN');
    try {
      await plant(owner, runs, fullTrain);
      for (let times = 0; times < 14; times += 1) await plant(owner, runs, fullTrain.map((sale) => ({ ...sale, status: 'cancelled' })));
      await plant(owner, full, Array.from({ length: others }, (_, i) => ({ berth: i % (others / PARTS) + 1, from: Math.floor(i * PARTS / others), to: Math.floor(i * PARTS / others) + 1, status: 'confirmed', otherDay: false })));
      await owner.query('ANALYZE bookings, berths');
      const plan = await planOfSearch(owner, runs);
      const searched = rowsHandled(plan);
      // On a table as small as this one, other ways are quick too. With 1.2 million bookings, only the price of this key was far below that of reading everything (0024).
      assert.match(JSON.stringify(plan), /"Index Name":"taken_by_run"[^{}]*"Index Cond":"\(CASE /);
      const joined = await rowsHandledByJoining(owner, runs, plans);
      t.diagnostic(`${searched} rows handled by the search, ${joined} by the rule for joining, for ${BERTHS + fullTrain.length} berths and taken parts`);
      for (const handled of [searched, joined]) assert.ok(handled >= BERTHS && handled <= 5 * (BERTHS + fullTrain.length), `${handled} rows handled`);
    } finally { await owner.query('ROLLBACK'); }
  });
});

/** Tells this connection how each statement ran, also those inside a function, as soon as rowsHandledByJoining asks for it. */
async function listenForPlans(owner: Client): Promise<Step[]> {
  const plans: Step[] = [];
  owner.on('notice', ({ message = '' }) => { if (message.includes('plan:')) plans.push((JSON.parse(message.slice(message.indexOf('{'))) as { Plan: Step }).Plan); });
  await owner.query("LOAD 'auto_explain'");
  return plans;
}

async function rowsHandledByJoining(owner: Client, runs: Runs, plans: Step[]): Promise<number> {
  for (const setting of ['log_nested_statements = on', 'log_analyze = on', 'log_timing = off', 'log_format = json', 'log_level = notice', 'log_min_duration = 0']) await owner.query(`SET LOCAL auto_explain.${setting}`);
  plans.length = 0;
  assert.equal(await join(owner, runs, 0, PARTS), true);
  await owner.query('SET LOCAL auto_explain.log_min_duration = -1');
  return Math.max(...plans.map(rowsHandled));
}

async function planOfSearch(owner: Client, runs: Runs): Promise<Step> {
  // The real statement, caught on its way to the database.
  let caught: { text: string; values: unknown[] } | undefined;
  const listener = { query: (text: string, values: unknown[]) => { caught = { text, values }; return Promise.resolve({ rows: [{ reused: true }] }); } };
  await search(listener as unknown as ClientBase, runs, 0, PARTS, 'first');
  assert.ok(caught);
  const { rows: [answer] } = await owner.query<{ 'QUERY PLAN': [{ Plan: Step }] }>(`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${caught.text}`, caught.values);
  assert.ok(answer);
  return answer['QUERY PLAN'][0].Plan;
}

interface Step { 'Actual Rows': number; 'Actual Loops': number; Plans?: Step[] }
/** All rows that any step of a plan gave or threw away. Comparing every berth with every booking shows here, although it reads nothing twice. */
function rowsHandled(step: Step): number {
  const removed = Object.entries(step).filter(([name]) => name.startsWith('Rows Removed by')).reduce((sum, [, count]) => sum + Number(count), 0);
  return (step['Actual Rows'] + removed) * step['Actual Loops'] + (step.Plans ?? []).reduce((sum, each) => sum + rowsHandled(each), 0);
}
