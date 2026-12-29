import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import type { Booking } from '../src/bookings.ts';
import { createPools } from '../src/db.ts';
import { DATABASE_URL, appForTest, patientPools, withNewKey } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const stations = ['A', 'B', 'C', 'D'];

/** A train from A to D, and short ways to use its bookings through the real routes. */
async function setUp(t: TestContext, berths: number, pools = createPools(DATABASE_URL)) {
  const app = appForTest(t, DATABASE_URL, pools);
  const train = await addTrain({ stations, berths });
  const post = (from: string, to: string, change: object = {}) => app.inject({
    method: 'POST', url: '/bookings', headers: withNewKey(),
    payload: { train, date: DATE, class: 'SL', from, to, passengerName: 'Asha', ...change },
  });
  const book = async (from: string, to: string): Promise<Booking> => {
    const response = await post(from, to);
    assert.equal(response.statusCode, 201, response.body);
    return response.json<Booking>();
  };
  return { app, train, post, book };
}

const cancel = (app: FastifyInstance, id: string) => app.inject({ method: 'POST', url: `/bookings/${id}/cancel` });

test('a booking gets a berth, and can be read again without the passenger\'s name', async (t) => {
  const { app, train, book } = await setUp(t, 1);
  const booking = await book('A', 'C');
  const { id, holdExpiresAt, ...rest } = booking;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(rest, {
    status: 'held', train, date: DATE, from: 'A', to: 'C', class: 'SL', coach: 'S1', berth: 1, farePaise: 30_000,
  });
  assert.ok(Date.parse(holdExpiresAt ?? '') > Date.now());
  const read = await app.inject({ method: 'GET', url: `/bookings/${id}` });
  assert.equal(read.statusCode, 200);
  assert.deepEqual(read.json(), booking);
});

test('I1: a berth is sold again only for segments that do not overlap', async (t) => {
  const { post, book } = await setUp(t, 1);
  await book('A', 'B');
  await book('C', 'D');
  for (const [from, to] of [['A', 'B'], ['A', 'C'], ['A', 'D'], ['B', 'D'], ['C', 'D']] as const) {
    const refused = await post(from, to);
    assert.equal(refused.statusCode, 409, `${from}-${to}`);
    assert.equal(refused.json<{ error: string }>().error, 'sold_out');
  }
  await book('B', 'C'); // One passenger gets off at B and C, and the next one boards.
});

test('the first berth that is free for the whole journey is chosen', async (t) => {
  const { book } = await setUp(t, 2);
  assert.equal((await book('A', 'C')).berth, 1);
  assert.equal((await book('B', 'D')).berth, 2);
  assert.equal((await book('C', 'D')).berth, 1);
});

test('cancelling frees the berth, and cancelling twice changes nothing', async (t) => {
  const { app, post, book } = await setUp(t, 1);
  const { id } = await book('A', 'D');
  assert.equal((await post('A', 'D')).statusCode, 409);
  for (let i = 0; i < 2; i += 1) {
    const response = await cancel(app, id);
    assert.equal(response.statusCode, 200);
    assert.equal(response.json<Booking>().status, 'cancelled');
  }
  const next = await book('A', 'D');
  await cancel(app, id); // A late repeat must not touch the new passenger's booking.
  assert.equal((await app.inject({ method: 'GET', url: `/bookings/${next.id}` })).json<Booking>().status, 'held');
});

test('a day on which the train does not run is refused', async (t) => {
  const { post } = await setUp(t, 1);
  const response = await post('A', 'D', { date: '2030-06-16' });
  assert.equal(response.statusCode, 404);
  assert.equal(response.json<{ error: string }>().error, 'no_such_train');
});

test('a journey that the train does not make is refused', async (t) => {
  const { post } = await setUp(t, 1);
  for (const [from, to] of [['C', 'A'], ['A', 'A'], ['A', 'XYZ'], ['XYZ', 'D']] as const) {
    const response = await post(from, to);
    assert.equal(response.statusCode, 400, `${from}-${to}`);
    assert.equal(response.json<{ error: string }>().error, 'no_such_journey');
  }
});

test('bad input is refused before it reaches the database', async (t) => {
  const { post } = await setUp(t, 1);
  const bad = [
    { date: '2030-02-30' }, { date: 'tomorrow' }, { date: '0000-01-01' }, { class: 'XX' }, { train: 99001 }, { train: '1' }, { from: 'a' },
    { passengerName: '' }, { passengerName: '  ' }, { passengerName: 'A\nB' }, { passengerName: 'A\u0000' },
    { passengerName: 'x'.repeat(101) }, { price: 0 }, { passengerName: undefined },
  ];
  for (const change of bad) {
    const response = await post('A', 'B', change);
    assert.equal(response.statusCode, 400, JSON.stringify(change));
    assert.equal(response.json<{ error: string }>().error, 'bad_request');
  }
});

test('names in other scripts are accepted', async (t) => {
  const { post } = await setUp(t, 1);
  assert.equal((await post('A', 'B', { passengerName: 'आशा शर्मा' })).statusCode, 201);
});

test('an unknown booking is a 404, and an id that is not an id is a 400', async (t) => {
  const app = appForTest(t);
  const nobody = '019b4d5e-0000-7000-8000-000000000000';
  assert.equal((await app.inject({ method: 'GET', url: `/bookings/${nobody}` })).statusCode, 404);
  assert.equal((await cancel(app, nobody)).statusCode, 404);
  for (const id of ['42', `urn:uuid:${nobody}`, `${nobody}0`]) {
    assert.equal((await app.inject({ method: 'GET', url: `/bookings/${id}` })).statusCode, 400, id);
  }
});

/**
 * Sends bookings while another sale of berth 1 is unfinished, and then ends that other sale. The server's clock for how long a buyer has been trying
 * stands still until then, and jumps ahead by "tryingFor" milliseconds, so a slow machine changes nothing.
 */
async function bookBehindAnother(t: TestContext, end: 'COMMIT' | 'ROLLBACK', { berths = 1, tryingFor = 0, buyers = 1 } = {}) {
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  const { train, post } = await setUp(t, berths, patientPools());
  return asOwner(async (other) => {
    const { rows } = await other.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await other.query('BEGIN');
    await other.query(`INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
      SELECT $1, r.id, b.id, 0, 3, 'Ravi', gen_random_uuid(), 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number)
      WHERE train_number = $1 AND b.number = 1`, [train]);

    // Our server cannot see the unfinished sale, so it picks the same berth, and PostgreSQL makes it wait.
    const slower = Array.from({ length: buyers }, () => post('B', 'C'));
    await asOwner(async (watcher) => {
      const deadline = Date.now() + 1500; // Without it, a missing constraint would leave this test waiting forever.
      for (let waiting = 0; waiting < buyers; await sleep(10)) {
        assert.ok(Date.now() < deadline, 'nobody waited for the unfinished sale');
        const found = await watcher.query('SELECT FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [rows[0]?.pid]);
        waiting = found.rowCount ?? 0;
      }
    });
    clock = tryingFor;
    await other.query(end);
    return Promise.all(slower);
  });
}

test('I1: when another sale of the last berth finishes first, the slower buyer hears that it is sold out', async (t) => {
  const [response] = await bookBehindAnother(t, 'COMMIT');
  assert.ok(response);
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json<{ error: string }>().error, 'sold_out');
});

test('buyers who lose the same berth all get another one, spread over the free berths', async (t) => {
  const responses = await bookBehindAnother(t, 'COMMIT', { berths: 40, buyers: 8 });
  const berths = responses.map((response) => {
    assert.equal(response.statusCode, 201, response.body);
    return response.json<Booking>().berth ?? 0;
  });
  assert.equal(new Set(berths).size, 8);
  // If each of them moved on to the next berth, they would keep meeting there, and end up on berths 2 to 9.
  assert.ok(Math.max(...berths) > 9, `berths ${berths.join()}`);
});

test('a buyer who has lost for half a second still gets another berth', async (t) => {
  const [response] = await bookBehindAnother(t, 'COMMIT', { berths: 2, tryingFor: 500 });
  assert.equal(response?.statusCode, 201, response?.body);
});

test('a buyer who has lost for more than a second is asked to try again', async (t) => {
  const [response] = await bookBehindAnother(t, 'COMMIT', { berths: 2, tryingFor: 1100 });
  assert.ok(response);
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json<{ error: string }>().error, 'just_sold');
});

test('when the other sale of the same berth is undone, the slower buyer gets the berth', async (t) => {
  const [response] = await bookBehindAnother(t, 'ROLLBACK');
  assert.ok(response);
  assert.equal(response.statusCode, 201, response.body);
});
