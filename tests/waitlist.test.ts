// I4: a freed berth goes to the first in line whose whole journey fits (provisional, see 0020). invariants.test.ts does the same with random steps.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { book, cancelBooking, findBooking, type Booking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { recordPayment } from '../src/payments.ts';
import { until } from './adversarial/support.ts';
import { DATABASE_URL, appDatabase, appForTest, withNewKey } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const HALF_AN_HOUR = 30 * 60_000;

/** A train from A to D, and short ways to buy, to wait in line and to look. "worker" is the database user of the worker. */
async function setUp(t: TestContext, berths = 1) {
  const [pool, worker] = [createPool(DATABASE_URL), createPool(appDatabase('booking_test', 'booking_worker'))];
  t.after(() => Promise.all([pool.end(), worker.end()]));
  const train = await addTrain({ stations: ['A', 'B', 'C', 'D'], berths });
  const ask = (from: string, to: string, waitlist: boolean, holdSeconds = 300) =>
    book(pool, { train, date: DATE, class: 'SL', from, to, passengerName: 'Asha', waitlist }, randomUUID(), { holdSeconds });
  const buy = async (from: string, to: string, holdSeconds?: number): Promise<Booking> => {
    const booking = await ask(from, to, false, holdSeconds);
    assert.ok(typeof booking === 'object', JSON.stringify(booking));
    return booking;
  };
  const wait = async (from: string, to: string): Promise<Booking> => {
    const booking = await ask(from, to, true);
    assert.ok(typeof booking === 'object', JSON.stringify(booking));
    assert.equal(booking.status, 'waiting');
    return booking;
  };
  /** The state of each of these bookings, with its berth if it has one. */
  const look = (...bookings: Booking[]) => Promise.all(bookings.map(async ({ id }) => {
    const found = await findBooking(pool, id);
    return [found?.status, found?.berth].filter((part) => part !== undefined).join(' ');
  }));
  return { pool, worker, train, ask, buy, wait, look };
}

/** Lets the time pass that a hold has. Only the owner can do that, with the rules switched off in this one transaction. */
const letItRunOut = (id: string) => asOwner(async (owner) => {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query('UPDATE bookings SET hold_expires_at = now() WHERE id = $1', [id]);
  await owner.query('COMMIT');
});

/**
 * Takes "first" in a transaction that stays open, starts "second", waits until PostgreSQL says that the second waits for the first, and only then ends
 * the first. So the two always meet. "between" runs in the open transaction just before its end.
 */
async function meet<T>(
  t: TestContext, first: (client: PoolClient) => Promise<unknown>, second: () => Promise<T>,
  end: 'COMMIT' | 'ROLLBACK' = 'COMMIT', between?: (client: PoolClient) => Promise<unknown>,
): Promise<T> {
  const pool = createPool(DATABASE_URL);
  t.after(() => pool.end());
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [self] } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await first(client);
    const answer = second();
    answer.catch(() => undefined); // It is awaited below. Until then, a failure must not end the process.
    for (const giveUp = Date.now() + 1500; ; await sleep(5)) {
      const { rowCount } = await pool.query('SELECT FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [self?.pid]);
      if (rowCount) break;
      assert.ok(Date.now() < giveUp, 'the second never had to wait for the first');
    }
    await between?.(client);
    await client.query(end);
    return await answer;
  } finally {
    client.release(true);
  }
}

const cancelIn = (client: Pick<PoolClient, 'query'>, { id }: Booking) => client.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [id]);
const holdIn = (client: PoolClient, train: string, from: number, to: number) => client.query(`
  INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
  SELECT $1, r.id, b.id, $2, $3, 'Ravi', gen_random_uuid(), 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number)
  WHERE train_number = $1`, [train, from, to]);

test('whoever wants to wait gets a place in line when the train is sold out, and a berth if one is free', async (t) => {
  const app = appForTest(t);
  const train = await addTrain({ stations: ['A', 'B'], berths: 1 });
  const post = (waitlist: unknown) => app.inject({ method: 'POST', url: '/bookings', headers: withNewKey(),
    payload: { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha', ...(waitlist !== undefined && { waitlist }) } });
  const first = await post(true);
  assert.equal(first.json<Booking>().status, 'held', first.body);
  assert.equal((await post(undefined)).statusCode, 409);
  assert.equal((await post(false)).statusCode, 409);
  assert.equal((await post('yes')).statusCode, 400);

  const waiting = await post(true);
  assert.equal(waiting.statusCode, 201, waiting.body);
  const { id, ...rest } = waiting.json<Booking>();
  assert.deepEqual(rest, { status: 'waiting', train, date: DATE, from: 'A', to: 'B', class: 'SL', farePaise: 15_000 });
  const read = await app.inject({ method: 'GET', url: `/bookings/${id}` });
  assert.deepEqual(read.json(), { id, ...rest });
  const cancelled = await app.inject({ method: 'POST', url: `/bookings/${id}/cancel` });
  assert.deepEqual(cancelled.json(), { id, ...rest, status: 'cancelled' });
});

test('I4: a freed berth goes to the first in line whose whole journey fits, and then to the next', async (t) => {
  const { pool, train, buy, wait, look } = await setUp(t);
  const sold = await buy('A', 'C');
  await buy('C', 'D');
  const line = [await wait('A', 'D'), await wait('B', 'C'), await wait('A', 'C'), await wait('A', 'B'), await wait('A', 'B')];
  const before = Date.now();
  assert.equal((await cancelBooking(pool, sold.id))?.status, 'cancelled');
  // The first needs C to D as well. The second fits. The third would overlap with them, and the fourth takes what is left.
  assert.deepEqual(await look(...line), ['waiting', 'held 1', 'waiting', 'held 1', 'waiting']);
  for (const promoted of [line[1], line[3]]) {
    const deadline = Date.parse((await findBooking(pool, promoted?.id ?? ''))?.holdExpiresAt ?? '');
    assert.ok(deadline >= before + HALF_AN_HOUR - 5_000 && deadline <= Date.now() + HALF_AN_HOUR + 5_000, String(deadline - before));
  }
  const { rows } = await pool.query<{ id: string }>(`SELECT o.booking_id AS id FROM outbox o JOIN bookings k ON k.id = o.booking_id
    WHERE k.train_number = $1 AND o.kind = 'berth_offered'`, [train]);
  assert.deepEqual(rows.map(({ id }) => id).sort(), [line[1]?.id, line[3]?.id].sort());
});

test('I4: only the line for the same class and the same day gets the berth', async (t) => {
  const { pool, train, buy, wait, look } = await setUp(t);
  await asOwner(async (owner) => {
    await owner.query("INSERT INTO runs (train_number, departs_on) VALUES ($1, '2030-06-16')", [train]);
    await owner.query("INSERT INTO berths (train_number, class, coach, number) VALUES ($1, '3A', 'B1', 7)", [train]);
  });
  const other = async (change: object) => {
    const wanted = { train, date: DATE, class: 'SL', from: 'A', to: 'D', passengerName: 'Asha', waitlist: true, ...change };
    assert.ok(typeof await book(pool, wanted, randomUUID()) === 'object');
    const waiting = await book(pool, wanted, randomUUID());
    assert.ok(typeof waiting === 'object');
    return waiting;
  };
  const sold = await buy('A', 'D');
  const [tomorrow, better] = [await other({ date: '2030-06-16' }), await other({ class: '3A' })];
  const mine = await wait('A', 'D');
  await cancelBooking(pool, sold.id);
  assert.deepEqual(await look(tomorrow, better, mine), ['waiting', 'waiting', 'held 1']);
});

test('I4: when a hold runs out, the worker\'s step gives the berth to the first in line, and later to the next', async (t) => {
  const { worker, buy, wait, look } = await setUp(t);
  const end = (id: string) => worker.query("UPDATE bookings SET status = 'expired' WHERE id = $1", [id]);
  const over = await buy('A', 'D', 0);
  const [first, second] = [await wait('A', 'D'), await wait('A', 'D')];
  await end(over.id);
  assert.deepEqual(await look(over, first, second), ['expired 1', 'held 1', 'waiting']);
  await letItRunOut(first.id); // They do not pay.
  await end(first.id);
  assert.deepEqual(await look(first, second), ['expired 1', 'held 1']);
});

test('I4: neither the server nor the worker can give out a berth, change the line or skip it', async (t) => {
  const { pool, worker, train, buy, wait, look } = await setUp(t, 2);
  const [one] = [await buy('A', 'D'), await buy('A', 'D')];
  const [first, second] = [await wait('A', 'D'), await wait('A', 'D')];
  for (const user of [pool, worker]) {
    await assert.rejects(user.query("UPDATE bookings SET status = 'held' WHERE id = $1", [second.id]), /only ends holds|ends within an hour/);
    await assert.rejects(user.query('UPDATE bookings SET waitlist_number = 0 WHERE id = $1', [second.id]), /permission denied/);
    await assert.rejects(user.query("UPDATE bookings SET status = 'held', berth_id = 1, hold_expires_at = now() WHERE id = $1", [second.id]), /permission denied/);
    await assert.rejects(user.query('SELECT give_to_the_line()'), /can only be called as triggers/);
  }
  await assert.rejects(worker.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [first.id]), /the worker only ends holds/);
  for (const to of ['confirmed', 'expired']) {
    await assert.rejects(pool.query('UPDATE bookings SET status = $2 WHERE id = $1', [first.id, to]), /cannot go from waiting/);
  }
  const insert = (columns: string, values: string) => pool.query(`
    INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status${columns})
    SELECT $1, id, 'SL', 0, 3, 'Asha', gen_random_uuid(), 'waiting'${values} FROM runs WHERE train_number = $1`, [train]);
  await assert.rejects(insert(', waitlist_number', ', 1'), /permission denied/);
  await assert.rejects(insert(', hold_expires_at', ', now()'), /no berth and no deadline/);
  await assert.rejects(insert(', berth_id', `, (SELECT min(id) FROM berths WHERE train_number = '${train}')`), /no berth and no deadline/);
  assert.deepEqual(await look(one, first, second), ['held 1', 'waiting', 'waiting']);
});

test('I4: even the owner cannot give somebody no berth, a berth of another class, or a different berth later', async (t) => {
  const { train, buy, wait, look } = await setUp(t);
  await asOwner((owner) => owner.query("INSERT INTO berths (train_number, class, coach, number) VALUES ($1, '3A', 'B1', 7)", [train]));
  const [sold, waiting] = [await buy('A', 'D'), await wait('A', 'D')];
  const berth = "(SELECT id FROM berths WHERE train_number = $2 AND class = '3A')";
  const change = (id: string, sql: string) => asOwner((owner) => owner.query(`UPDATE bookings SET ${sql} WHERE id = $1 AND train_number = $2`, [id, train]));
  const hold = "status = 'held', hold_expires_at = now() + interval '5 minutes'";
  await assert.rejects(change(waiting.id, hold), /waiting_without_a_berth/);
  await assert.rejects(change(waiting.id, `${hold}, berth_id = ${berth}`), /foreign key/);
  await assert.rejects(change(sold.id, `berth_id = ${berth}`), /berth of a booking cannot be changed/);
  assert.deepEqual(await look(sold, waiting), ['held 1', 'waiting']);
});

test('somebody who gives up waiting gets no berth, and a payment for a place in line is refunded', async (t) => {
  const { pool, buy, wait, look } = await setUp(t);
  const sold = await buy('A', 'D');
  const [first, second] = [await wait('A', 'D'), await wait('A', 'D')];
  assert.equal(await recordPayment(pool, { paymentId: randomUUID(), bookingId: second.id, amountPaise: second.farePaise ?? 0 }), 'refund');
  assert.equal((await cancelBooking(pool, first.id))?.status, 'cancelled');
  await cancelBooking(pool, sold.id);
  assert.deepEqual(await look(first, second), ['cancelled', 'held 1']);
  assert.equal(await recordPayment(pool, { paymentId: randomUUID(), bookingId: second.id, amountPaise: second.farePaise ?? 0 }), 'confirmed');
});

test('I3: a repeated request keeps its one place in line, also after it became a berth', async (t) => {
  const { pool, train, buy } = await setUp(t);
  const sold = await buy('A', 'D');
  const key = randomUUID();
  const wanted = { train, date: DATE, class: 'SL', from: 'A', to: 'D', passengerName: 'Asha', waitlist: true };
  const answers = await Promise.all(Array.from({ length: 8 }, () => book(pool, wanted, key)));
  const ids = new Set(answers.map((answer) => (typeof answer === 'object' ? answer.id : answer)));
  assert.equal(ids.size, 1, [...ids].join());
  assert.equal(await book(pool, { ...wanted, class: '3A' }, key), 'key_reused');
  assert.equal(await book(pool, { ...wanted, passengerName: 'Ravi' }, key), 'key_reused');
  await cancelBooking(pool, sold.id);
  const later = await book(pool, wanted, key);
  assert.ok(typeof later === 'object');
  assert.deepEqual([later.id, later.status, later.berth], [[...ids][0], 'held', 1]);
  assert.equal((await pool.query('SELECT FROM bookings WHERE train_number = $1', [train])).rowCount, 2);
});

test('I3: a copy that arrives while the first one is joining the line gets the same place', async (t) => {
  const { pool, train, buy } = await setUp(t);
  await buy('A', 'D');
  const key = randomUUID();
  const copy = await meet(t, (client) => client.query(`
    INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status)
    SELECT $1, id, 'SL', 0, 3, 'Asha', $2, 'waiting' FROM runs WHERE train_number = $1`, [train, key]),
  () => book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'D', passengerName: 'Asha', waitlist: true }, key));
  assert.ok(typeof copy === 'object', JSON.stringify(copy));
  const { rows } = await pool.query<{ id: string }>("SELECT id FROM bookings WHERE train_number = $1 AND status = 'waiting'", [train]);
  assert.deepEqual(rows, [{ id: copy.id }]);
});

test('I4: two cancellations at once that only together make room for the first in line', async (t) => {
  const { pool, buy, wait, look } = await setUp(t);
  const [start, end] = [await buy('A', 'B'), await buy('B', 'D')];
  const line = [await wait('A', 'D'), await wait('A', 'B')];
  // The other way around, both would look at a berth that the other one still blocks, and nobody would get it.
  await meet(t, (client) => client.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [end.id]), () => cancelBooking(pool, start.id));
  assert.deepEqual(await look(...line), ['held 1', 'waiting']);
});

test('I4: somebody who joins while the last berth is being freed gets that berth instead of waiting for nothing', async (t) => {
  const { buy, ask } = await setUp(t);
  const sold = await buy('A', 'D');
  const joined = await meet(t, (client) => cancelIn(client, sold), () => ask('A', 'D', true));
  assert.ok(typeof joined === 'object', JSON.stringify(joined));
  assert.deepEqual([joined.status, joined.berth], ['held', 1]);
});

test('I4: a berth that is freed while somebody joins the line goes to them', async (t) => {
  const { pool, train, buy } = await setUp(t);
  const sold = await buy('A', 'D');
  await meet(t, (client) => client.query(`
    INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status)
    SELECT $1, id, 'SL', 0, 3, 'Asha', gen_random_uuid(), 'waiting' FROM runs WHERE train_number = $1`, [train]), () => cancelBooking(pool, sold.id));
  const { rows } = await pool.query<{ status: string }>('SELECT status FROM bookings WHERE train_number = $1 ORDER BY id', [train]);
  assert.deepEqual(rows.map(({ status }) => status), ['cancelled', 'held']);
});

for (const [end, state] of [['COMMIT', 'waiting'], ['ROLLBACK', 'held 1']] as const) {
  test(`I1: a buyer who takes another part of the berth during the promotion (${end}), and then the first in line is ${state}`, async (t) => {
    const { pool, train, buy, wait, look } = await setUp(t);
    const sold = await buy('A', 'C');
    const first = await wait('A', 'D');
    const cancelled = await meet(t, (client) => holdIn(client, train, 2, 3), () => cancelBooking(pool, sold.id), end);
    assert.equal(cancelled?.status, 'cancelled');
    assert.deepEqual(await look(first), [state]);
  });
}

test('I4: when the first in line gives up during the promotion, the berth goes to the second', async (t) => {
  const { pool, buy, wait, look } = await setUp(t);
  const sold = await buy('A', 'D');
  const [first, second] = [await wait('A', 'D'), await wait('A', 'D')];
  await meet(t, (client) => cancelIn(client, first), () => cancelBooking(pool, sold.id));
  assert.deepEqual(await look(first, second), ['cancelled', 'held 1']);
});

test('a circle of waiting between a buyer and a promotion is undone, and the berth still goes to the next in line', async (t) => {
  const { pool, train, buy, wait, look } = await setUp(t);
  const sold = await buy('A', 'C');
  const [first, second] = [await wait('A', 'D'), await wait('A', 'B')];
  // The promotion of the first waits for this buyer's C to D. Then the buyer's transaction needs the first's row, which the promotion has locked.
  const cancelled = await meet(t, (client) => holdIn(client, train, 2, 3), () => cancelBooking(pool, sold.id), 'COMMIT', async (client) => {
    await sleep(300); // Whoever has waited for a second first is told of the circle, and that must be the promotion.
    await cancelIn(client, first);
  });
  assert.equal(cancelled?.status, 'cancelled');
  assert.deepEqual(await look(first, second), ['cancelled', 'held 1']);
});

test('a second circle in the same cancellation undoes all of it, and repeating the request works', async (t) => {
  const { pool, train, buy, wait, look } = await setUp(t);
  const sold = await buy('A', 'C');
  const first = await wait('A', 'D');
  const buyer = await pool.connect();
  try {
    await buyer.query('BEGIN');
    const { rows: [self] } = await buyer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await holdIn(buyer, train, 2, 3);
    // Without a time limit, because that would end the cancellation at about the same moment.
    const cancelling = asOwner((client) => cancelIn(client, sold)).then(() => 'saved', (error: unknown) => (error as { code?: string }).code);
    await until('the promotion to wait for the buyer', async () =>
      (await pool.query('SELECT FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [self?.pid])).rowCount === 1);
    await sleep(300); // Whoever has waited for a second first is told of the circle, and that must be the promotion.
    await cancelIn(buyer, first); // The first circle. The promotion gives back what it has locked for the first in line, and tries again.
    await sleep(300);
    const second = cancelIn(buyer, sold).catch(() => undefined); // The cancellation keeps this row until its end, so now neither can go on.
    assert.equal(await cancelling, '40P01');
    await second;
  } finally {
    buyer.release(true); // Undoes everything that the buyer did.
  }
  await until('the buyer to be gone', async () => (await look(first))[0] === 'waiting');
  assert.deepEqual(await look(sold, first), ['held 1', 'waiting']);
  assert.equal((await cancelBooking(pool, sold.id))?.status, 'cancelled');
  assert.deepEqual(await look(first), ['held 1']);
});

test('two programs that free berths on the same two trains in opposite orders never wait for each other in a circle', async (t) => {
  const { pool, train } = await setUp(t, 10);
  const other = await addTrain({ stations: ['A', 'B', 'C', 'D'], berths: 10 });
  const hold = async (number: string) => {
    const booking = await book(pool, { train: number, date: DATE, class: 'SL', from: 'A', to: 'D', passengerName: 'Asha' }, randomUUID());
    assert.ok(typeof booking === 'object');
    return booking.id;
  };
  const cancelBoth = (ids: string[]) => pool.query(`
    WITH wanted AS MATERIALIZED (SELECT id FROM unnest($1::uuid[]) WITH ORDINALITY AS u (id, n) ORDER BY n)
    UPDATE bookings k SET status = 'cancelled' FROM wanted WHERE k.id = wanted.id`, [ids]);
  for (let round = 0; round < 5; round += 1) {
    const one = [await hold(train), await hold(other)];
    const two = [await hold(other), await hold(train)];
    // Somebody has both turns until the two programs wait, so that they start at the same moment.
    const both = await asOwner(async (rival) => {
      await rival.query('BEGIN');
      const { rows: [self] } = await rival.query<{ pid: number }>("SELECT pg_backend_pid() AS pid, take_turn(id, 'SL') FROM runs WHERE train_number = ANY ($1)", [[train, other]]);
      const cancelling = Promise.allSettled([cancelBoth(one), cancelBoth(two)]);
      await until('both to wait', async () => (await pool.query(
        "SELECT FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0 AND datname = current_database() AND pid <> $1 AND usename = 'booking_app'", [self?.pid])).rowCount === 2);
      await rival.query('COMMIT');
      return cancelling;
    });
    assert.deepEqual(both.map((each) => each.status === 'fulfilled' ? each.value.rowCount : String(each.reason)), [2, 2]);
  }
});

test('no database user can keep a turn beyond its transaction, or lock a line in another way', async (t) => {
  const { pool, worker, train, buy, wait, look } = await setUp(t);
  const sold = await buy('A', 'D');
  const first = await wait('A', 'D');
  const { rows: [run] } = await pool.query<{ id: number }>('SELECT id FROM runs WHERE train_number = $1', [train]);
  const client = await pool.connect();
  try {
    await client.query('SELECT take_turn($1, $2)', [run?.id, 'SL']);
    await client.query('SELECT pg_advisory_lock($1, n) FROM generate_series(1, 4) n', [run?.id]); // The turn before migration 0011.
    for (const [user, sql] of [[pool, 'SELECT FROM lines FOR UPDATE'], [worker, 'SELECT FROM lines FOR UPDATE'], [pool, 'DO $$ BEGIN LOCK TABLE lines; END $$'], [worker, "SELECT take_turn(1, 'SL')"]] as const) {
      await assert.rejects(user.query(sql), { code: '42501' }, sql);
    }
    await assert.rejects(pool.query("SELECT take_turn($1, 'no such class')", [run?.id]), { code: '23514' }); // Otherwise it would leave a row that nobody can remove.
    assert.equal((await cancelBooking(pool, sold.id))?.status, 'cancelled');
  } finally {
    client.release(true);
  }
  assert.deepEqual(await look(first), ['held 1']);
});

test('whoever wants to wait never hears that the train is sold out, only that trying again helps', async (t) => {
  const { pool, train } = await setUp(t);
  const tryOnce = async () => { await sleep(1_100); return 'sold_out' as const; }; // Longer than the server tries.
  const ask = (waitlist: boolean) => book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha', waitlist }, randomUUID(), { tryOnce });
  assert.deepEqual(await Promise.all([ask(true), ask(false)]), ['just_sold', 'sold_out']);
});

test('joining, and freeing a berth, are refused in a transaction that cannot see what others did in the meantime', async (t) => {
  const { pool, buy, wait, look } = await setUp(t);
  const sold = await buy('A', 'D');
  const first = await wait('A', 'D');
  for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
    for (const sql of ["UPDATE bookings SET status = 'cancelled' WHERE id = $1", `
      INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status)
      SELECT train_number, run_id, class, from_stop, to_stop, 'Asha', gen_random_uuid(), 'waiting' FROM bookings WHERE id = $1`]) {
      const client = await pool.connect();
      try {
        await client.query(`BEGIN ISOLATION LEVEL ${level}`);
        await assert.rejects(client.query(sql, [sold.id]), /read committed/, level);
      } finally {
        client.release(true);
      }
    }
  }
  assert.deepEqual(await look(sold, first), ['held 1', 'waiting']);
});

test('I1, I4: while many people join, buy and cancel at the same moment, nobody waits for a berth that is free', { timeout: 60_000 }, async (t) => {
  const { pool, train, ask } = await setUp(t, 2);
  const journeys: [string, string][] = [['A', 'D'], ['A', 'B'], ['B', 'D'], ['C', 'D']];
  const counts = { promoted: 0, waited: 0 };
  let active: string[] = [];
  for (let round = 0; round < 40; round += 1) {
    const leaving = active.splice(0, 3);
    const answers = await Promise.all([
      ...leaving.map((id) => cancelBooking(pool, id)),
      ...Array.from({ length: 5 }, (_, i) => {
        const [from, to] = journeys[(round + i) % 4] ?? ['A', 'D'];
        return ask(from, to, i > 0);
      }),
    ]);
    active = active.concat(answers.slice(leaving.length).filter((answer) => typeof answer === 'object').map((answer) => answer.id));
    const { rows: [now] } = await pool.query<{ overlaps: number; forgotten: number; waiting: number }>(`
      WITH mine AS (SELECT * FROM bookings WHERE train_number = $1), taken AS (SELECT * FROM mine WHERE status IN ('held', 'confirmed'))
      SELECT (SELECT count(*) FROM taken a JOIN taken b ON a.id < b.id AND a.berth_id = b.berth_id AND a.from_stop < b.to_stop AND b.from_stop < a.to_stop)::integer AS overlaps,
        (SELECT count(*) FROM mine w JOIN berths b ON b.train_number = $1 WHERE w.status = 'waiting' AND NOT EXISTS (
          SELECT FROM taken k WHERE k.berth_id = b.id AND k.from_stop < w.to_stop AND w.from_stop < k.to_stop))::integer AS forgotten,
        (SELECT count(*) FROM mine WHERE status = 'waiting')::integer AS waiting`, [train]);
    assert.deepEqual([now?.overlaps, now?.forgotten], [0, 0], `round ${round}`);
    counts.waited += now?.waiting ?? 0;
  }
  const { rowCount } = await pool.query("SELECT FROM outbox o JOIN bookings k ON k.id = o.booking_id WHERE k.train_number = $1 AND o.kind = 'berth_offered'", [train]);
  counts.promoted = rowCount ?? 0;
  assert.ok(counts.promoted >= 20 && counts.waited >= 20, JSON.stringify(counts)); // Otherwise this test would not be testing much.
});
