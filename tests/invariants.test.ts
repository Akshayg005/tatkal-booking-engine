// I1 under random bookings and cancellations, by one user at a time. races.test.ts adds buyers at the same moment.
// For thousands of sequences: npm run test:invariants -- 5000
// A failure prints a seed and a path. To repeat its shortest sequence: npm run test:invariants -- 1 <seed> <path>
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import * as fc from 'fast-check';
import type { Pool } from 'pg';
import { book, cancelBooking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { DATABASE_URL } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const [, , sequences = '200', seed, path] = process.argv;
const SEQUENCES = Number(sequences);
const SEED = seed === undefined ? randomInt(2 ** 31) : Number(seed);
const LANES = path === undefined ? 8 : 1; // Each sequence has a train of its own, so lanes never touch each other's berths.
const TIME_LIMIT = 30_000 + SEQUENCES * 200;
const MAX_STEPS = 50; // Sequences have 1 to 50 steps, about 25 on average.
const STATIONS = ['A', 'B', 'C', 'D', 'E', 'F'];
const BERTHS = 3;

type Step = { book: { from: number; to: number } } | { cancel: number };

const bookStep: fc.Arbitrary<Step> = fc.integer({ min: 0, max: STATIONS.length - 2 }).chain((from) =>
  fc.integer({ min: from + 1, max: STATIONS.length - 1 }).map((to) => ({ book: { from, to } })));
/** Cancels one of the bookings that are active at that moment. */
const cancelStep: fc.Arbitrary<Step> = fc.nat({ max: MAX_STEPS }).map((nth) => ({ cancel: nth }));
// Without size: 'max', fast-check would stop at 10 steps.
const steps = fc.array(fc.oneof({ weight: 2, arbitrary: bookStep }, { weight: 1, arbitrary: cancelStep }),
  { minLength: 1, maxLength: MAX_STEPS, size: 'max' });

/** Finds double sales by comparing every pair of stops itself, without the constraint or its range type. */
async function doubleSales(pool: Pool, train: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(`
    SELECT count(*)::integer AS count FROM bookings a JOIN bookings b
      ON a.run_id = b.run_id AND a.berth_id = b.berth_id AND a.id < b.id
    WHERE a.run_id = (SELECT id FROM runs WHERE train_number = $1)
      AND a.cancelled_at IS NULL AND b.cancelled_at IS NULL AND a.from_stop < b.to_stop AND b.from_stop < a.to_stop`, [train]);
  return rows[0]?.count ?? -1;
}

test('I1: random bookings and cancellations never sell a berth twice', { timeout: TIME_LIMIT + 10_000 }, async (t) => {
  t.diagnostic(`${SEQUENCES} sequences, seeds ${SEED} to ${SEED + LANES - 1}`);
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const counts = { booked: 0, refused: 0, cancelled: 0 };

  const runSequence = async (sequence: Step[], signal?: AbortSignal) => {
    const train = await addTrain({ stations: STATIONS, berths: BERTHS });
    // What we expect: for each berth, who holds each segment.
    const berths = Array.from({ length: BERTHS }, () => Array<string>(STATIONS.length - 1).fill(''));
    const active: string[] = [];

    for (const step of sequence) {
      signal?.throwIfAborted();
      if ('cancel' in step) {
        if (active.length === 0) continue;
        const [id = ''] = active.splice(step.cancel % active.length, 1);
        assert.equal((await cancelBooking(pool, id))?.status, 'cancelled');
        for (const segments of berths) segments.forEach((holder, i) => { if (holder === id) segments[i] = ''; });
        counts.cancelled += 1;
        continue;
      }
      const { from, to } = step.book;
      const free = berths.findIndex((segments) => segments.slice(from, to).every((holder) => holder === ''));
      const result = await book(pool, {
        train, date: DATE, class: 'SL', from: STATIONS[from] ?? '', to: STATIONS[to] ?? '', passengerName: 'Asha',
      }, randomUUID());
      if (free < 0) {
        assert.equal(result, 'sold_out');
        counts.refused += 1;
        continue;
      }
      assert.ok(typeof result === 'object', `berth ${free + 1} is free, but the answer was ${JSON.stringify(result)}`);
      assert.equal(result.berth, free + 1);
      berths[free]?.fill(result.id, from, to);
      active.push(result.id);
      counts.booked += 1;
    }
    assert.equal(await doubleSales(pool, train), 0, 'a berth was sold twice');
  };

  // One check runs its sequences one after another, so several checks run side by side.
  const lanes = await Promise.allSettled(Array.from({ length: LANES }, (_, lane) => fc.assert(
    fc.property(steps, (sequence, { signal }) => runSequence(sequence, signal)),
    {
      seed: SEED + lane,
      numRuns: Math.ceil(SEQUENCES / LANES),
      ...(path === undefined ? {} : { path, endOnFailure: true }),
      // Also limits how long it may take to shorten a failure. A run that is cut off counts as a failure.
      plugins: [fc.interruptAfterTimeLimit(TIME_LIMIT, { failOnInterrupt: true })],
    },
  )));
  for (const lane of lanes) if (lane.status === 'rejected') throw lane.reason;
  t.diagnostic(JSON.stringify(counts));
  if (path !== undefined) return;
  // If one of these were rare, the test would not be testing much.
  for (const count of Object.values(counts)) assert.ok(count > SEQUENCES, JSON.stringify(counts));
});

test('I1: the database refuses an overlapping sale even if our code asks for it', async (t) => {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const train = await addTrain({ stations: STATIONS, berths: 1 });
  await asOwner((owner) => owner.query("INSERT INTO runs (train_number, departs_on) VALUES ($1, '2030-06-16')", [train]));
  const insert = (from: number, to: number, date = DATE) => pool.query(`
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key)
    SELECT $1, r.id, b.id, $2, $3, 'Asha', gen_random_uuid() FROM runs r JOIN berths b USING (train_number)
    WHERE train_number = $1 AND r.departs_on = $4`, [train, from, to, date]);
  await insert(1, 3);
  await assert.rejects(insert(2, 4), /no_berth_sold_twice/);
  await assert.rejects(insert(1, 3), /no_berth_sold_twice/);
  await assert.rejects(insert(4, 99), /foreign key/); // There is no stop 99.
  await insert(3, 5);
  await insert(0, 1);
  await insert(1, 3, '2030-06-16'); // Another day is another journey.
  await assert.rejects(insert(3, 3), /check constraint/);
});
