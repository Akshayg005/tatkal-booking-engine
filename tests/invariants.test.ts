// I1 under random bookings and cancellations, by one user at a time. races.test.ts adds buyers at the same moment.
// For thousands of sequences: npm run test:invariants -- 5000
// To repeat a run exactly, add the seed that it printed: npm run test:invariants -- 5000 1346139683
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { book, cancelBooking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { DATABASE_URL } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const [, , SEQUENCES = 200, SEED = randomInt(2 ** 31)] = process.argv.map(Number);
const SIDE_BY_SIDE = 8; // Each sequence has a train of its own, so these never touch each other's berths.
const STEPS = 25;
const STATIONS = ['A', 'B', 'C', 'D', 'E', 'F'];
const BERTHS = 3;

/** Random numbers that repeat exactly for the same seed (the "mulberry32" method). */
function randomFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6D2B79F5) | 0;
    let n = Math.imul(state ^ (state >>> 15), 1 | state);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return Math.floor((((n ^ (n >>> 14)) >>> 0) / 2 ** 32) * below);
  };
}

/** Finds double sales by comparing every pair of stops itself, without the constraint or its range type. */
async function doubleSales(pool: Pool, train: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(`
    SELECT count(*)::integer AS count FROM bookings a JOIN bookings b
      ON a.run_id = b.run_id AND a.berth_id = b.berth_id AND a.id < b.id
    WHERE a.run_id = (SELECT id FROM runs WHERE train_number = $1)
      AND a.cancelled_at IS NULL AND b.cancelled_at IS NULL AND a.from_stop < b.to_stop AND b.from_stop < a.to_stop`, [train]);
  return rows[0]?.count ?? -1;
}

test('I1: random bookings and cancellations never sell a berth twice', {
  timeout: 30_000 + SEQUENCES * 200,
}, async (t) => {
  t.diagnostic(`${SEQUENCES} sequences of ${STEPS} steps, seed ${SEED}`);
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const counts = { booked: 0, refused: 0, cancelled: 0 };

  const runSequence = async (sequence: number) => {
    const random = randomFrom(SEED + sequence);
    const train = await addTrain({ stations: STATIONS, berths: BERTHS });
    // What we expect: for each berth, who holds each segment.
    const berths = Array.from({ length: BERTHS }, () => Array<string>(STATIONS.length - 1).fill(''));
    const active: string[] = [];

    for (let step = 0; step < STEPS; step += 1) {
      const where = `seed ${SEED}, sequence ${sequence}, step ${step}`;
      if (active.length > 0 && random(3) === 0) {
        const [id = ''] = active.splice(random(active.length), 1);
        assert.equal((await cancelBooking(pool, id))?.status, 'cancelled', where);
        for (const segments of berths) segments.forEach((holder, i) => { if (holder === id) segments[i] = ''; });
        counts.cancelled += 1;
        continue;
      }
      const from = random(STATIONS.length - 1);
      const to = from + 1 + random(STATIONS.length - 1 - from);
      const free = berths.findIndex((segments) => segments.slice(from, to).every((holder) => holder === ''));
      const result = await book(pool, {
        train, date: DATE, class: 'SL', from: STATIONS[from] ?? '', to: STATIONS[to] ?? '', passengerName: 'Asha',
      });
      if (free < 0) {
        assert.equal(result, 'sold_out', where);
        counts.refused += 1;
        continue;
      }
      assert.ok(typeof result === 'object', `${where}: berth ${free + 1} is free, but the answer was ${JSON.stringify(result)}`);
      assert.equal(result.berth, free + 1, where);
      berths[free]?.fill(result.id, from, to);
      active.push(result.id);
      counts.booked += 1;
    }
    assert.equal(await doubleSales(pool, train), 0, `seed ${SEED}, sequence ${sequence}`);
  };
  let next = 0;
  await Promise.all(Array.from({ length: SIDE_BY_SIDE }, async () => {
    while (next < SEQUENCES) {
      next += 1;
      await runSequence(next);
    }
  }));
  t.diagnostic(JSON.stringify(counts));
  // If one of these were rare, the test would not be testing much.
  for (const count of Object.values(counts)) assert.ok(count > SEQUENCES, JSON.stringify(counts));
});

test('I1: the database refuses an overlapping sale even if our code asks for it', async (t) => {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const train = await addTrain({ stations: STATIONS, berths: 1 });
  await asOwner((owner) => owner.query("INSERT INTO runs (train_number, departs_on) VALUES ($1, '2030-06-16')", [train]));
  const insert = (from: number, to: number, date = DATE) => pool.query(`
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name)
    SELECT $1, r.id, b.id, $2, $3, 'Asha' FROM runs r JOIN berths b USING (train_number)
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
