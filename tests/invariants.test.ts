// I1, I2, I3, I4 and I6 under random holds, waiting, payments, expiries and cancellations, by one user at a time. races.test.ts adds buyers at the same moment.
// For thousands of sequences: npm run test:invariants -- 5000
// A failure prints a seed and a path. To repeat its shortest sequence: npm run test:invariants -- 1 <seed> <path>
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import * as fc from 'fast-check';
import type { Pool } from 'pg';
import { book, cancelBooking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { recordPayment } from '../src/payments.ts';
import { DATABASE_URL } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const [, , sequences = '200', seed, path] = process.argv;
const SEQUENCES = Number(sequences);
const SEED = seed === undefined ? randomInt(2 ** 31) : Number(seed);
const LANES = path === undefined ? 8 : 1; // Each sequence has a train of its own, so lanes never touch each other's berths.
const TIME_LIMIT = 30_000 + SEQUENCES * 200;
const MAX_STEPS = 50; // Sequences have 1 to 50 steps, about 25 on average.
const STATIONS = ['A', 'B', 'C', 'D', 'E', 'F'];
const BERTHS = 2; // Few, so that people often have to wait.

type Step = { hold: { from: number; to: number; inTime: boolean; waitlist: boolean } } | { pay: number } | { cancel: number } | 'expire';

const bookStep: fc.Arbitrary<Step> = fc.integer({ min: 0, max: STATIONS.length - 2 }).chain((from) =>
  fc.record({ to: fc.integer({ min: from + 1, max: STATIONS.length - 1 }), inTime: fc.boolean(), waitlist: fc.nat({ max: 3 }).map((n) => n > 0) })
    .map((rest) => ({ hold: { from, ...rest } })));
/** Pays for or cancels one of the bookings that keep a berth, or wait for one, at that moment. */
const payStep: fc.Arbitrary<Step> = fc.nat({ max: MAX_STEPS }).map((nth) => ({ pay: nth }));
const cancelStep: fc.Arbitrary<Step> = fc.nat({ max: MAX_STEPS }).map((nth) => ({ cancel: nth }));
// Without size: 'max', fast-check would stop at 10 steps.
const steps = fc.array(fc.oneof({ weight: 5, arbitrary: bookStep }, { weight: 4, arbitrary: payStep }, { weight: 2, arbitrary: cancelStep },
  { weight: 1, arbitrary: fc.constant<Step>('expire') }), { minLength: 1, maxLength: MAX_STEPS, size: 'max' });

/** Finds double sales by comparing every pair of stops itself, without the constraint or its range type. */
async function doubleSales(pool: Pool, train: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(`
    SELECT count(*)::integer AS count FROM bookings a JOIN bookings b
      ON a.run_id = b.run_id AND a.berth_id = b.berth_id AND a.id < b.id
    WHERE a.run_id = (SELECT id FROM runs WHERE train_number = $1)
      AND a.status IN ('held', 'confirmed') AND b.status IN ('held', 'confirmed') AND a.from_stop < b.to_stop AND b.from_stop < a.to_stop`, [train]);
  return rows[0]?.count ?? -1;
}

test('I1, I2, I3, I4, I6: random holds, payments, expiries and cancellations never sell a berth twice, skip nobody in line, and lose no payment', { timeout: TIME_LIMIT + 10_000 }, async (t) => {
  t.diagnostic(`${SEQUENCES} sequences, seeds ${SEED} to ${SEED + LANES - 1}`);
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const counts = { held: 0, refused: 0, paid: 0, paidLate: 0, paidTwice: 0, paidWaiting: 0, expired: 0, cancelled: 0, waited: 0, promoted: 0, gaveUp: 0 };

  const runSequence = async (sequence: Step[], signal?: AbortSignal) => {
    const train = await addTrain({ stations: STATIONS, berths: BERTHS });
    // What we expect: for each berth, who holds each segment.
    const berths = Array.from({ length: BERTHS }, () => Array<string>(STATIONS.length - 1).fill(''));
    // The waiting ones among them are in the order of joining.
    const active: { id: string; fare: number; from: number; to: number; state: 'waiting' | 'held' | 'over' | 'confirmed'; paymentId?: string }[] = [];
    const refunds: string[] = [];
    const payments: string[] = [];
    const ended = new Map<string, string>();
    const offers: string[] = [];
    const end = (ids: string[], status: string) => {
      const freed = berths.filter((segments) => segments.some((holder) => ids.includes(holder)));
      for (const segments of freed) segments.forEach((holder, i) => { if (ids.includes(holder)) segments[i] = ''; });
      for (const id of ids) ended.set(id, status);
      active.splice(0, active.length, ...active.filter(({ id }) => !ended.has(id)));
      // One look along the line is enough for each berth: whoever does not fit now will not fit when even more of it is taken.
      for (const segments of freed) {
        for (const waiting of active.filter(({ state }) => state === 'waiting')) {
          if (segments.slice(waiting.from, waiting.to).some((holder) => holder !== '')) continue;
          segments.fill(waiting.id, waiting.from, waiting.to);
          waiting.state = 'held';
          offers.push(waiting.id);
        }
      }
    };

    for (const step of sequence) {
      signal?.throwIfAborted();
      if (step === 'expire') {
        const over = active.filter(({ state }) => state === 'over').map(({ id }) => id);
        const { rows } = await pool.query<{ id: string }>(`UPDATE bookings SET status = 'expired'
          WHERE train_number = $1 AND status = 'held' AND now() >= hold_expires_at RETURNING id`, [train]);
        assert.deepEqual(rows.map(({ id }) => id).sort(), over.sort());
        end(over, 'expired');
        counts.expired += over.length;
        continue;
      }
      if (!('hold' in step)) {
        const nth = 'pay' in step ? step.pay : step.cancel;
        const chosen = active[nth % active.length];
        if (!chosen) continue;
        if ('pay' in step) {
          const paymentId = randomUUID();
          payments.push(paymentId);
          const payment = { paymentId, bookingId: chosen.id, amountPaise: chosen.fare };
          assert.equal(await recordPayment(pool, payment), chosen.state === 'held' ? 'confirmed' : 'refund');
          assert.equal(await recordPayment(pool, payment), 'repeated');
          if (chosen.state === 'held') {
            Object.assign(chosen, { state: 'confirmed', paymentId });
            counts.paid += 1;
          } else {
            refunds.push(paymentId);
            counts[({ over: 'paidLate', confirmed: 'paidTwice', waiting: 'paidWaiting' } as const)[chosen.state]] += 1;
          }
          continue;
        }
        const over = chosen.state === 'over'; // Then it is too late to cancel, and the berth stays blocked until the hold is ended.
        assert.equal((await cancelBooking(pool, chosen.id))?.status, over ? 'held' : 'cancelled');
        if (over) continue;
        counts[chosen.state === 'waiting' ? 'gaveUp' : 'cancelled'] += 1;
        end([chosen.id], 'cancelled');
        if (chosen.paymentId !== undefined) refunds.push(chosen.paymentId);
        continue;
      }
      const { from, to, inTime, waitlist } = step.hold;
      const free = berths.findIndex((segments) => segments.slice(from, to).every((holder) => holder === ''));
      const result = await book(pool, {
        train, date: DATE, class: 'SL', from: STATIONS[from] ?? '', to: STATIONS[to] ?? '', passengerName: 'Asha', waitlist,
      }, randomUUID(), { holdSeconds: inTime ? 300 : 0 }); // A hold of 0 seconds is over from the start.
      if (free < 0 && waitlist) {
        assert.ok(typeof result === 'object', JSON.stringify(result));
        assert.deepEqual([result.status, result.berth], ['waiting', undefined]);
        active.push({ id: result.id, fare: result.farePaise ?? 0, from, to, state: 'waiting' });
        counts.waited += 1;
        continue;
      }
      if (free < 0) {
        assert.equal(result, 'sold_out');
        counts.refused += 1;
        continue;
      }
      assert.ok(typeof result === 'object', `berth ${free + 1} is free, but the answer was ${JSON.stringify(result)}`);
      assert.equal(result.berth, free + 1);
      berths[free]?.fill(result.id, from, to);
      active.push({ id: result.id, fare: result.farePaise ?? 0, from, to, state: inTime ? 'held' : 'over' });
      counts.held += 1;
    }
    assert.equal(await doubleSales(pool, train), 0, 'a berth was sold twice');
    const { rows } = await pool.query<{ id: string; status: string; berth: number | null }>(`SELECT k.id, k.status, b.number AS berth
      FROM bookings k LEFT JOIN berths b ON b.id = k.berth_id WHERE k.train_number = $1`, [train]);
    const expected = new Map([...ended, ...active.map(({ id, state }) => [id, state === 'over' ? 'held' : state] as const)]);
    assert.deepEqual(new Map(rows.map(({ id, status }) => [id, status])), expected);
    // Everybody has the berth that we expect, so nobody was skipped.
    for (const { id, status, berth } of rows) {
      if (status === 'held' || status === 'confirmed') assert.ok(berths[(berth ?? 0) - 1]?.includes(id), `berth ${berth}`);
    }
    const offered = await pool.query<{ id: string }>(`SELECT o.booking_id AS id FROM outbox o JOIN bookings k ON k.id = o.booking_id
      WHERE k.train_number = $1 AND o.kind = 'berth_offered'`, [train]);
    assert.deepEqual(offered.rows.map(({ id }) => id).sort(), offers.sort());
    counts.promoted += offers.length;
    const jobs = await pool.query<{ paymentId: string }>(`SELECT payment_id AS "paymentId" FROM outbox
      WHERE kind = 'refund' AND payment_id = ANY ($1)`, [payments]);
    assert.deepEqual(jobs.rows.map(({ paymentId }) => paymentId).sort(), refunds.sort());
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
  for (const count of Object.values(counts)) assert.ok(count > SEQUENCES / 5, JSON.stringify(counts));
});

test('I1: a paid berth stays taken, for the search as well', async (t) => {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const train = await addTrain({ stations: ['A', 'B'], berths: 1 });
  const buy = () => book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' }, randomUUID());
  const booking = await buy();
  assert.ok(typeof booking === 'object');
  assert.equal(await recordPayment(pool, { paymentId: randomUUID(), bookingId: booking.id, amountPaise: 15_000 }), 'confirmed');
  assert.equal(await buy(), 'sold_out');
});

test('I1: the database refuses an overlapping sale even if our code asks for it', async (t) => {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const train = await addTrain({ stations: STATIONS, berths: 1 });
  await asOwner((owner) => owner.query("INSERT INTO runs (train_number, departs_on) VALUES ($1, '2030-06-16')", [train]));
  const insert = (from: number, to: number, date = DATE) => pool.query(`
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
    SELECT $1, r.id, b.id, $2, $3, 'Asha', gen_random_uuid(), 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number)
    WHERE train_number = $1 AND r.departs_on = $4`, [train, from, to, date]);
  await insert(1, 3);
  await assert.rejects(insert(2, 4), /no_berth_sold_twice/);
  const { rows: [first] } = await pool.query<{ id: string }>('SELECT id FROM bookings WHERE train_number = $1', [train]);
  assert.equal(await recordPayment(pool, { paymentId: randomUUID(), bookingId: first?.id ?? '', amountPaise: 30_000 }), 'confirmed'); // Paid or not, the berth is taken.
  await assert.rejects(insert(1, 3), /no_berth_sold_twice/);
  await assert.rejects(insert(4, 99), /foreign key/); // There is no stop 99.
  await insert(3, 5);
  await insert(0, 1);
  await insert(1, 3, '2030-06-16'); // Another day is another journey.
  await assert.rejects(insert(3, 3), /check constraint/);
});
