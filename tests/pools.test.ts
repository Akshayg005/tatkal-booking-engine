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
import { Busy, createPool, createPools, keepOpen, type ImpatientPool, type Pools } from '../src/db.ts';
import { DATABASE_URL, DEAD_DATABASE_URL, PAYMENT_SECRET, appForTest, openFirst, sendPayment } from './helpers.ts';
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
async function whileFull(pool: ImpatientPool, use: () => Promise<void>): Promise<void> {
  await openFirst(pool);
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

/** Connections that are open, for each kind of work. A connection still on its way counts as well, so wait until all are idle. */
const idle = (pools: Pools) => Object.values(pools as unknown as Record<string, Pool>).map((pool) => pool.idleCount);
const sizes = (pools: Pools) => Object.values(pools as unknown as Record<string, Pool>).map((pool) => pool.options.max);

test('SEC-045: every connection is open before the first request, stays open, and comes back by itself after a restart of the database', { timeout: 20_000 }, async (t) => {
  const { pools, answers } = await setUp(t);
  for (const pool of Object.values(pools) as Pool[]) assert.equal(pool.options.idleTimeoutMillis, 0);
  const pids = new Set<number>();
  for (const pool of Object.values(pools) as Pool[]) pool.on('connect', (client) => { pids.add((client as unknown as { processID: number }).processID); });
  await keepOpen(pools);
  assert.deepEqual(idle(pools), sizes(pools));
  const first = [...pids];
  assert.equal(first.length, sizes(pools).reduce((sum, size) => sum + size));
  const spared = first.slice(0, 3); // Some are idle while the others are missing, and must not be handed out instead of opening new ones.
  await asOwner((owner) => owner.query('SELECT pg_terminate_backend(pid) FROM unnest($1::integer[]) AS pid', [first.slice(3)]));
  while (idle(pools).reduce((sum, count) => sum + count) > spared.length) await sleep(1);
  await sleep(2_500); // Nobody asks for anything meanwhile.
  assert.deepEqual(idle(pools), sizes(pools));
  assert.equal(pids.size, 2 * first.length - spared.length, 'those that were still open must be kept, and no more than needed opened');
  assert.equal(await answers.sales(), 201);
});

test('SEC-045: opening a connection may take longer than a request waits, and the next request gets it', { timeout: 10_000 }, async (t) => {
  const { hostname, port } = new URL(DATABASE_URL);
  const slow = net.createServer((near) => {
    const far = net.connect(Number(port), hostname);
    for (const socket of [near, far]) socket.on('error', () => undefined).on('close', () => { near.destroy(); far.destroy(); });
    near.pipe(far);
    setTimeout(() => far.pipe(near), 1_000); // PostgreSQL's first answer takes a second.
  }).listen(0, '127.0.0.1');
  await once(slow, 'listening');
  const url = new URL(DATABASE_URL);
  url.port = String((slow.address() as net.AddressInfo).port);
  url.hostname = '127.0.0.1';
  const pool = createPool(url.href, { max: 1, wait: 300 });
  t.after(async () => { await pool.end(); slow.close(); });
  let opened = 0;
  pool.on('connect', () => { opened += 1; });
  const start = performance.now();
  await assert.rejects(Promise.all([pool.query('SELECT 1'), pool.connect()]), Busy);
  assert.ok(performance.now() - start < 800, 'a request waited until the connection was open');
  await assert.rejects(pool.query('SELECT 1'), Busy); // Waits behind the two that gave up, and gives up as well.
  assert.equal(pool.waiting, 0);
  while (opened === 0) await sleep(10);
  assert.deepEqual((await pool.query<{ n: number }>('SELECT 2 AS n')).rows, [{ n: 2 }]);
  assert.deepEqual([opened, pool.totalCount, pool.idleCount, pool.waiting], [1, 1, 1, 0]);
});

test('SEC-045: without a database, opening the connections neither fails nor holds up the start for long', { timeout: 10_000 }, async (t) => {
  const silent = net.createServer(() => undefined).listen(0, '127.0.0.1');
  await once(silent, 'listening');
  t.after(() => silent.close());
  for (const address of [DEAD_DATABASE_URL, `postgres://booking_app:none@127.0.0.1:${(silent.address() as net.AddressInfo).port}/none`]) {
    const pools = createPools(address);
    const start = performance.now();
    await keepOpen(pools);
    assert.ok(performance.now() - start < 3_000);
    await Promise.all((Object.values(pools) as Pool[]).map((pool) => pool.end()));
  }
});

test('sixty people who wait for their turn to join a line keep nobody from reading or cancelling a booking', { timeout: 10_000 }, async (t) => {
  const { app, pools, full, buy } = await setUp(t);
  await openFirst(pools.sales, pools.buyers);
  const mine = await Promise.all(Array.from({ length: 5 }, async () => (await buy()).json<Booking>().id));
  await asOwner(async (slow) => {
    await slow.query('BEGIN');
    await slow.query("SELECT take_turn((SELECT id FROM runs WHERE train_number = $1), 'SL')", [full]);
    const joining = Array.from({ length: 60 }, () => buy(randomUUID(), { train: full, waitlist: true }));
    while (pools.joining.waiting < 5) await sleep(1);
    const answers = await Promise.all(mine.flatMap((id) => [app.inject({ method: 'GET', url: `/bookings/${id}` }), app.inject({ method: 'POST', url: `/bookings/${id}/cancel` })]));
    assert.ok(pools.joining.waiting > 0, 'nobody was waiting any more');
    assert.deepEqual(new Set(answers.map(({ statusCode }) => statusCode)), new Set([200]));
    await slow.query('ROLLBACK');
    await Promise.all(joining);
  });
});

test('a cancellation that waits too long for its turn is "busy", and nothing was cancelled', { timeout: 10_000 }, async (t) => {
  const { app, train, buy } = await setUp(t);
  const { id } = (await buy()).json<Booking>();
  const refused = await asOwner(async (slow) => {
    await slow.query('BEGIN');
    await slow.query("SELECT take_turn((SELECT id FROM runs WHERE train_number = $1), 'SL')", [train]);
    const answer = await app.inject({ method: 'POST', url: `/bookings/${id}/cancel` });
    await slow.query('ROLLBACK');
    return answer;
  });
  assert.deepEqual([refused.statusCode, refused.json<{ error: string }>().error], [503, 'busy']);
  assert.equal((await app.inject({ method: 'GET', url: `/bookings/${id}` })).json<Booking>().status, 'held');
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
    while (pools.sales.waiting < 50) await sleep(1);
    assert.equal((await buy()).statusCode, 503);
    assert.equal(pools.sales.waiting, 50); // They still wait, so the last one did not wait with them.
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
    const { pools, train, buy } = await setUp(t);
    await openFirst(pools.sales);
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
