// Claims: a buyer who loses a race gets another free berth, and the server tries for up to a second (0014). Every booking
// is over before a shutdown cuts it off after 5 seconds (SEC-013).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Client } from 'pg';
import { buildApp } from '../../src/app.ts';
import { book } from '../../src/bookings.ts';
import { Busy, createPool, createPools } from '../../src/db.ts';
import { DATABASE_URL, PAYMENT_SECRET, withNewKey } from '../helpers.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';

/** A train with 20 berths, and a server with a single connection for sales, as if other requests kept the other seven busy. */
async function setUp(t: TestContext) {
  const pools = createPools(DATABASE_URL);
  const pool = pools.sales;
  pool.options.max = 1;
  const app = buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools, logger: false });
  t.after(() => app.close());
  const train = await addTrain({ stations: ['A', 'B'], berths: 20 });
  const buy = () => app.inject({
    method: 'POST', url: '/bookings', headers: withNewKey(),
    payload: { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' },
  });
  /** Somebody else's sale of berth 1, left unfinished. */
  const beginSale = async (stranger: Client) => {
    await stranger.query('BEGIN');
    await stranger.query(`INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
      SELECT $1, r.id, b.id, 0, 1, 'Ravi', gen_random_uuid(), 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number)
      WHERE train_number = $1 AND b.number = 1`, [train]);
  };
  return { pool, train, buy, beginSale };
}

test('a buyer who waited for a connection still gets another berth after losing one race', async (t) => {
  const { pool, buy, beginSale } = await setUp(t);
  const answer = await asOwner(async (stranger) => {
    const busy = await pool.connect();
    const buyer = buy();
    await sleep(300);
    await beginSale(stranger);
    busy.release();
    await sleep(300); // The buyer now waits for the sale of berth 1. The other 19 berths are free.
    await stranger.query('COMMIT');
    return buyer;
  });
  assert.equal(answer.statusCode, 201, answer.body);
});

test('SEC-013: a booking that stays within every single limit is answered within 5 seconds', { timeout: 20_000 }, async (t) => {
  const { pool, buy, beginSale } = await setUp(t);
  const WAIT = 300; // Shorter than the limit of half a second, also on a busy machine.
  const { answer, took } = await asOwner(async (stranger) => {
    await beginSale(stranger);
    const first = await pool.connect();
    const start = performance.now();
    const buyer = buy().then((answer) => ({ answer, took: performance.now() - start }));
    await sleep(WAIT); // 1. Wait for a connection, to find the journey.
    first.release();
    const second = await pool.connect();
    await sleep(WAIT); // 2. Wait for a connection again, to book.
    second.release();
    await sleep(WAIT); // 3. Wait for somebody else's sale. After 0.2 seconds, take another berth.
    await stranger.query('ROLLBACK');
    return buyer;
  });
  assert.equal(answer.statusCode, 201, answer.body);
  assert.ok(took < 5000, `the answer took ${Math.round(took)} ms, and a shutdown cuts it off after 5000`);
});

test('SEC-013: no step starts that could end too late, so many slow steps end with "busy"', async (t) => {
  const { pool, train } = await setUp(t);
  const slow = createPool(DATABASE_URL, { max: 1 }); // Waits for up to 2 seconds, unlike the server's own.
  t.after(() => slow.end());
  const [client, start] = [await slow.connect(), performance.now()];
  let tries = 0;
  const booking = book(slow, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' }, randomUUID(), {
    tryOnce: async () => { tries += 1; await sleep(1_300); return 'just_sold'; },
  });
  booking.catch(() => undefined); // It is awaited below.
  await sleep(1_800);
  client.release();
  await assert.rejects(booking, Busy); // After 1.8 + 1.3 seconds, looking for the key could still take 2 more.
  assert.equal(tries, 1);
  assert.ok(performance.now() - start < 4_900);
  assert.equal(pool.totalCount, 0); // Not used here.
});
