// Each kind of work has database connections of its own (0024), and whoever gets none in time hears "busy", never an error 500.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';
import { buildApp } from '../src/app.ts';
import { book, type Booking } from '../src/bookings.ts';
import { createPools } from '../src/db.ts';
import { DATABASE_URL, DEAD_DATABASE_URL, PAYMENT_SECRET, appForTest, sendPayment } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

async function setUp(t: TestContext, berths = 5) {
  const pools = createPools(DATABASE_URL);
  const app = buildApp({ queue: false, pools, logger: false, paymentSecret: PAYMENT_SECRET });
  t.after(() => app.close());
  const train = await addTrain({ stations: ['A', 'B'], berths });
  const full = await addTrain({ stations: ['A', 'B'], berths: 0 });
  const buy = async (key: string = randomUUID(), change: object = {}) => app.inject({
    method: 'POST', url: '/bookings', headers: { 'idempotency-key': key },
    payload: { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha', ...change },
  });
  const answers = {
    sales: async () => (await buy()).statusCode,
    joining: async () => (await buy(randomUUID(), { train: full, waitlist: true })).statusCode,
    buyers: async () => (await app.inject({ method: 'GET', url: `/bookings/${randomUUID()}` })).statusCode,
    payments: async () => (await sendPayment(app, { paymentId: randomUUID(), bookingId: 'unknown', amountPaise: 1 })).statusCode,
    health: async () => (await app.inject({ method: 'GET', url: '/health' })).statusCode,
  };
  return { app, pools, train, full, buy, answers };
}

/** Takes every connection of a pool, and gives them back afterwards. */
async function whileFull(pool: Pool, use: () => Promise<void>): Promise<void> {
  const clients = await Promise.all(Array.from({ length: pool.options.max }, () => pool.connect()));
  try {
    await use();
  } finally {
    clients.forEach((client) => client.release());
  }
}

for (const full of ['sales', 'joining', 'buyers', 'payments', 'health', 'queue'] as const) {
  test(`when the connections for ${full} are all in use, everything else goes on`, async (t) => {
    const { pools, answers } = await setUp(t);
    const normal = { sales: 201, joining: 201, buyers: 404, payments: 200, health: 200 };
    await whileFull(pools[full], async () => {
      for (const kind of Object.keys(normal) as (keyof typeof normal)[]) {
        const refused = kind === full || (full === 'sales' && kind === 'joining'); // Only who found no berth joins the line.
        assert.equal(await answers[kind](), refused ? 503 : normal[kind], kind);
      }
    });
  });
}

test('sixty people who wait for their turn to join a line keep nobody from reading or cancelling a booking', { timeout: 10_000 }, async (t) => {
  const { app, pools, full, buy } = await setUp(t);
  const mine = await Promise.all(Array.from({ length: 5 }, async () => (await buy()).json<Booking>().id));
  await asOwner(async (slow) => {
    await slow.query('BEGIN');
    await slow.query("SELECT take_turn((SELECT id FROM runs WHERE train_number = $1), 'SL')", [full]);
    const joining = Array.from({ length: 60 }, () => buy(randomUUID(), { train: full, waitlist: true }));
    while (pools.joining.waitingCount < 5) await sleep(1);
    const answers = await Promise.all(mine.flatMap((id) => [app.inject({ method: 'GET', url: `/bookings/${id}` }), app.inject({ method: 'POST', url: `/bookings/${id}/cancel` })]));
    assert.ok(pools.joining.waitingCount > 0, 'nobody was waiting any more');
    assert.deepEqual(new Set(answers.map(({ statusCode }) => statusCode)), new Set([200]));
    await slow.query('ROLLBACK');
    await Promise.all(joining);
  });
});

test('a buyer who gets no connection in time hears that they can ask again, and when', async (t) => {
  const { pools, buy } = await setUp(t);
  await whileFull(pools.sales, async () => {
    const start = performance.now();
    const answer = await buy();
    assert.equal(answer.statusCode, 503);
    assert.equal(answer.headers['retry-after'], '1');
    assert.equal(answer.json<{ error: string }>().error, 'busy');
    assert.ok(performance.now() - start < 1_000);
  });
});

test('when many are waiting for a connection already, the next one is refused at once', async (t) => {
  const { pools, buy } = await setUp(t);
  await whileFull(pools.sales, async () => {
    const waiting = Array.from({ length: 50 }, () => buy());
    while (pools.sales.waitingCount < 50) await sleep(1);
    assert.equal((await buy()).statusCode, 503);
    assert.equal(pools.sales.waitingCount, 50); // They still wait, so the last one did not wait with them.
    await Promise.all(waiting);
  });
});

test('a database that cannot be reached is an error of ours, and not "busy"', async (t) => {
  const answer = await appForTest(t, DEAD_DATABASE_URL).inject({
    method: 'POST', url: '/bookings', headers: { 'idempotency-key': randomUUID() },
    payload: { train: '99001', date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' },
  });
  assert.equal(answer.statusCode, 500);
});

test('a database that takes too long to let a new connection in is "busy", because it has done nothing yet', async (t) => {
  const silent = net.createServer(() => undefined); // Takes the call and says nothing, as an overloaded machine does.
  silent.listen(0, '127.0.0.1');
  await once(silent, 'listening');
  const app = appForTest(t, `postgres://booking_app:none@127.0.0.1:${(silent.address() as net.AddressInfo).port}/none`);
  t.after(() => silent.close());
  const answer = await app.inject({ method: 'GET', url: `/bookings/${randomUUID()}` });
  assert.deepEqual([answer.statusCode, answer.json<{ error: string }>().error], [503, 'busy']);
});

test('everybody who asks about the health at the same moment shares one question to the database', async (t) => {
  const { pools, answers } = await setUp(t);
  const asked = t.mock.method(pools.health, 'query');
  assert.deepEqual(new Set(await Promise.all(Array.from({ length: 100 }, answers.health))), new Set([200]));
  assert.equal(asked.mock.callCount(), 1);
  assert.equal(await answers.health(), 200);
  assert.equal(asked.mock.callCount(), 2); // An old answer is never given again.
});

for (const [seconds, outcome] of [[0.5, 'the same booking'], [1.6, 'or hears to send it again']] as const) {
  test(`I3: a copy of a request that takes ${seconds} seconds to save gets ${outcome}`, async (t) => {
    const { train, buy } = await setUp(t);
    const key = randomUUID();
    const answers = await asOwner(async (original) => {
      await original.query('BEGIN');
      await original.query(`
        INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
        SELECT $1, r.id, b.id, 0, 1, 'Asha', $2, 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number)
        WHERE train_number = $1 AND b.number = 1`, [train, key]);
      const copies = [buy(key), buy(key)];
      await sleep(seconds * 1_000);
      await original.query('COMMIT');
      return Promise.all(copies);
    });
    const { rows } = await asOwner((owner) => owner.query<{ id: string }>('SELECT id FROM bookings WHERE train_number = $1', [train]));
    assert.equal(rows.length, 1);
    for (const answer of answers) {
      if (seconds > 1) assert.equal(answer.json<{ error: string }>().error, 'just_sold', answer.body);
      else assert.equal(answer.json<Booking>().id, rows[0]?.id, answer.body);
    }
    assert.equal((await buy(key)).json<Booking>().id, rows[0]?.id);
  });
}

test('a sale that waits too long for another one, or loses a race, does not cost a connection', async (t) => {
  const { pools, train, buy } = await setUp(t, 20);
  const full = await addTrain({ stations: ['A', 'B'], berths: 1 });
  let opened = 0;
  pools.sales.on('connect', () => { opened += 1; });
  await asOwner(async (stuck) => {
    await stuck.query('BEGIN');
    await stuck.query(`
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
      SELECT train_number, r.id, b.id, 0, 1, 'Ravi', gen_random_uuid(), 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number)
      WHERE train_number = ANY ($1) AND b.number = 1`, [[train, full]]);
    const start = performance.now();
    assert.equal((await buy()).statusCode, 201); // Tries berth 1 first, and gives up on it after 0.2 seconds.
    assert.ok(performance.now() - start >= 200, 'it did not wait for the sale that is stuck');
    const last = buy(randomUUID(), { train: full });
    await sleep(100);
    await stuck.query('COMMIT');
    assert.equal((await last).statusCode, 409);
  });
  assert.equal(opened, 1);
});

test('a sale that fails in any other way does not give its connection back, because a transaction may still be open on it', async (t) => {
  const { pools, train } = await setUp(t);
  const booking = book(pools.sales, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' }, randomUUID(), {
    tryOnce: async (client) => {
      await client.query('BEGIN');
      throw new Error('out of the blue');
    },
  });
  await assert.rejects(booking, /out of the blue/);
  assert.equal(pools.sales.totalCount, 0);
});
