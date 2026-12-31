// Claims (0015): a repeated request gets the booking that its key already has, also if it arrives while the first one is
// still being saved, and after an error of ours a repeat tells the buyer what happened (I3).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Client } from 'pg';
import { buildApp } from '../../src/app.ts';
import type { Booking } from '../../src/bookings.ts';
import { createPool, createPools, type Pools } from '../../src/db.ts';
import { DATABASE_URL, PAYMENT_SECRET, allFrom, openFirst, patientPools } from '../helpers.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';
import { openWire } from './support.ts';

/**
 * A train from A to D, a way to send a booking with a key of our choice, and a look at what was really saved. There is one server for each of the pools, and they take turns.
 * In one server, copies share one try and never meet in the database (0023). With several, only the database is left to keep the promise.
 */
async function setUp(t: TestContext, berths: number, ...pools: Pools[]) {
  const apps = (pools.length > 0 ? pools : [createPools(DATABASE_URL)]).map((own) => buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools: own, logger: false }));
  t.after(() => Promise.all(apps.map((app) => app.close())));
  let sent = 0;
  const train = await addTrain({ stations: ['A', 'B', 'C', 'D'], berths });
  const send = async (key: string, change: object = {}) => {
    const app = apps[sent % apps.length] ?? assert.fail();
    sent += 1;
    const response = await app.inject({
      method: 'POST', url: '/bookings', headers: { 'idempotency-key': key },
      payload: { train, date: DATE, class: 'SL', from: 'A', to: 'D', passengerName: 'Asha', ...change },
    });
    const { id = '', error = '' } = response.json<Partial<Booking> & { error?: string }>();
    return `${response.statusCode} ${id || error}`; // Such as "201 <id>" or "409 sold_out".
  };
  const saved = async (key: string) => (await asOwner((owner) => owner.query<{ id: string }>(
    'SELECT id FROM bookings WHERE idempotency_key = $1', [key]))).rows.map(({ id }) => id);
  const sold = async () => (await asOwner((owner) => owner.query('SELECT FROM bookings WHERE train_number = $1', [train]))).rowCount;
  return { train, send, saved, sold };
}

/** Starts somebody else's sale of the first free berth, and leaves it unfinished. */
async function beginSale(stranger: Client, train: string): Promise<void> {
  await stranger.query('BEGIN');
  const { rowCount } = await stranger.query(`
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
    SELECT $1, r.id, b.id, 0, 3, 'Ravi', gen_random_uuid(), 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number)
    WHERE train_number = $1 AND NOT EXISTS (SELECT FROM bookings k WHERE k.berth_id = b.id AND k.cancelled_at IS NULL)
    ORDER BY b.number LIMIT 1`, [train]);
  assert.equal(rowCount, 1);
}

/** Returns once this many requests wait for the stranger's sale. */
async function untilWaiting(stranger: Client, count: number): Promise<void> {
  const { rows } = await stranger.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  await asOwner(async (watcher) => {
    const deadline = Date.now() + 1500; // Less than the 2 seconds after which PostgreSQL gives up on them.
    for (;;) {
      const { rowCount } = await watcher.query(
        'SELECT FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [rows[0]?.pid]);
      if (rowCount === count) return;
      assert.ok(Date.now() < deadline, `${rowCount} of ${count} requests are waiting`);
      await sleep(5);
    }
  });
}

test('I3: a copy that waited for more than a second gets the booking of its key, not "just sold"', async (t) => {
  const { train, send, saved } = await setUp(t, 5, patientPools(), patientPools());
  const key = randomUUID();
  const answers = await asOwner(async (stranger) => {
    await beginSale(stranger, train);
    const copies = [send(key), send(key)];
    await untilWaiting(stranger, 2);
    await sleep(1100);
    await stranger.query('ROLLBACK'); // One copy gets the berth. The other one waits for that, and loses to it.
    return Promise.all(copies);
  });
  const [id] = await saved(key);
  assert.ok(id, 'nothing was booked, so this proves nothing');
  assert.deepEqual(answers, [`201 ${id}`, `201 ${id}`]);
});

test('I3: a repeat of a saved booking does not have to wait for the sale of another berth', async (t) => {
  const { train, send } = await setUp(t, 3);
  const key = randomUUID();
  const first = await send(key);
  assert.match(first, /^201/);
  const repeat = await asOwner(async (stranger) => {
    await beginSale(stranger, train); // The next free berth. The repeat needs no berth at all.
    const answer = await send(key);
    await stranger.query('ROLLBACK');
    return answer;
  });
  assert.equal(repeat, first);
});

test('one sale that is stuck does not turn buyers away while other berths are free', async (t) => {
  const pools = createPools(DATABASE_URL);
  const { train, send } = await setUp(t, 20, pools);
  await openFirst(pools.sales); // Opening five at once may take longer than a buyer waits (0024), and that is not what this test is about.
  const answers = await asOwner(async (stuck) => {
    await beginSale(stuck, train);
    const all = await Promise.all(Array.from({ length: 5 }, () => send(randomUUID())));
    await stuck.query('ROLLBACK');
    return all;
  });
  assert.deepEqual(answers.map((answer) => answer.slice(0, 3)), ['201', '201', '201', '201', '201'], answers.join());
});

test('I3: copies that go for different berths at the same moment sell one berth, and all get it', async (t) => {
  const { train, send, sold } = await setUp(t, 60, ...Array.from({ length: 8 }, () => patientPools()));
  for (let round = 1; round <= 5; round += 1) {
    const key = randomUUID();
    const answers = await asOwner(async (stranger) => {
      await beginSale(stranger, train);
      const copies = Array.from({ length: 8 }, () => send(key));
      await untilWaiting(stranger, 8);
      await stranger.query('COMMIT'); // Every copy has lost its berth, so each of them now tries a random one.
      return Promise.all(copies);
    });
    assert.match(answers[0] ?? '', /^201/);
    assert.equal(new Set(answers).size, 1, answers.join());
    assert.equal(await sold(), round * 2); // The stranger's and ours.
  }
});

for (const servers of [1, 6]) test(`I3: one key for different journeys at the same moment books one of them, and refuses the others, on ${servers} server(s)`, async (t) => {
  const { send, sold } = await setUp(t, 30, ...Array.from({ length: servers }, () => patientPools()));
  for (let round = 1; round <= 10; round += 1) {
    const key = randomUUID();
    const answers = await Promise.all(['Asha', 'Ravi', 'Meena', 'Vijay', 'Leela', 'Kiran'].map((passengerName) => send(key, { passengerName })));
    assert.deepEqual(answers.map((answer) => answer.startsWith('201') ? '201' : answer).sort(), ['201', ...Array<string>(5).fill('422 key_reused')]);
    assert.equal(await sold(), round);
  }
});

test('I3: one key for two names never hands over the other booking, also after a second of lost races', async (t) => {
  const { train, send, saved } = await setUp(t, 5, patientPools(), patientPools());
  const key = randomUUID();
  const answers = await asOwner(async (stranger) => {
    await beginSale(stranger, train);
    const both = [send(key), send(key, { passengerName: 'Ravi' })];
    await untilWaiting(stranger, 2);
    await sleep(1100);
    await stranger.query('ROLLBACK'); // One of them gets the berth. The other one finds that booking with its last look.
    return Promise.all(both);
  });
  const [id] = await saved(key);
  assert.deepEqual(answers.sort(), [`201 ${id}`, '422 key_reused']);
});

test('I3: a copy that hangs does not keep its buyer waiting for long, and then the next one books', async (t) => {
  const wire = await openWire(t);
  const { send, sold } = await setUp(t, 3, createPools(wire.url));
  assert.match(await send(randomUUID()), /^201/); // The connection is open.
  wire.freeze(true);
  const key = randomUUID();
  const start = performance.now();
  const hanging = send(key);
  await sleep(500);
  const copy = send(key); // The buyer's phone has lost patience.
  assert.deepEqual(await Promise.all([hanging, copy]), ['500 internal_error', '500 internal_error']);
  assert.ok(performance.now() - start < 3_000, `${performance.now() - start} ms`);
  wire.cut();
  wire.freeze(false);
  const next = await send(key);
  assert.match(next, /^201/);
  assert.equal(await send(key), next);
  assert.equal(await sold(), 2);
});

test('I3: when the connection dies between saving and answering, the error is a 500 and a repeat gets the booking', async (t) => {
  const wire = await openWire(t);
  const pool = createPool(wire.url);
  const { send, saved, sold } = await setUp(t, 3, allFrom(pool));
  let cutting = true;
  pool.on('connect', (client) => {
    const query = client.query.bind(client) as (...args: unknown[]) => unknown;
    client.query = ((...args: unknown[]) => {
      if (cutting && String(args[0]).includes('INSERT INTO bookings')) wire.freeze(true); // The answer will not arrive.
      return query(...args);
    }) as typeof client.query;
  });

  const key = randomUUID();
  const first = send(key);
  const deadline = Date.now() + 2000;
  while ((await saved(key)).length === 0) assert.ok(Date.now() < deadline, 'the booking was never saved');
  wire.cut();
  cutting = false;
  wire.freeze(false);
  assert.equal(await first, '500 internal_error');
  const [id] = await saved(key);
  assert.equal(await send(key), `201 ${id}`);
  assert.equal(await sold(), 1);
});
