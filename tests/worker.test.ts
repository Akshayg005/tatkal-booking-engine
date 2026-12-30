// Holds end on time (I2), and every message and refund arrives at least once, whatever dies on the way (0018, 0019).
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { book, cancelBooking, findBooking, type Booking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { doJob, expireHolds, Resting, takeJob, type Log } from '../src/jobs.ts';
import { isSigned } from '../src/payment-signature.ts';
import { recordPayment } from '../src/payments.ts';
import { repeat } from '../src/repeat.ts';
import { openWire, portOf, until } from './adversarial/support.ts';
import { appDatabase } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

// Its own, because the worker ends every hold and takes every job that it finds. The tests in this file run one after another.
const DATABASE = 'booking_test_worker';
const SECRET = 'between-the-worker-and-the-outside';

/** A train, and two database users: "pool" is the server's, and "worker" the worker's. */
async function setUp(t: TestContext, berths = 1) {
  const [pool, worker] = [createPool(appDatabase(DATABASE)), createPool(appDatabase(DATABASE, 'booking_worker'))];
  t.after(() => Promise.all([pool.end(), worker.end()]));
  await asOwner((owner) => owner.query('TRUNCATE bookings, payments, outbox'), DATABASE);
  const train = await addTrain({ stations: ['A', 'B'], berths }, DATABASE);
  const hold = async (holdSeconds = 300): Promise<Booking> => {
    const result = await book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' }, randomUUID(), { holdSeconds });
    assert.ok(typeof result === 'object', JSON.stringify(result));
    return result;
  };
  /** A paid booking, so that there is a message to send. */
  const confirm = async () => {
    const { id, farePaise = 0 } = await hold();
    const paymentId = randomUUID();
    assert.equal(await recordPayment(pool, { paymentId, bookingId: id, amountPaise: farePaise }), 'confirmed');
    return { id, paymentId, amountPaise: farePaise };
  };
  return { pool, worker, train, hold, confirm };
}

const statusOf = async (pool: Pool, id: string) =>
  (await pool.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [id])).rows[0]?.status;
const openJobs = async (pool: Pool) => (await pool.query('SELECT FROM outbox WHERE done_at IS NULL')).rowCount;
/** Lets the time pass that a job has to wait for its next try. */
const jobsAreDue = (worker: Pool) => worker.query('UPDATE outbox SET next_try_at = now() WHERE done_at IS NULL');
/** Does every job that is due, as one lane for each kind would. */
async function sendAll(worker: Pool, url: string, log: Log = openLog().log, timeLimit?: number) {
  for (const kind of ['refund', 'message'] as const) while (await doJob(worker, { url, secret: SECRET }, kind, log, timeLimit));
}

interface Received { path: string; eventId: string; [field: string]: unknown }

type Answer = number | { status?: number; body: string | AsyncIterable<string> };

/** The programs that receive messages and refunds. The test decides what they answer, and when. Normally they repeat the event's id. */
async function openOutside(t: TestContext, answer: (received: Received, all: Received[]) => Answer | Promise<Answer> = () => 200) {
  const received: Received[] = [];
  const respond = async (request: http.IncomingMessage, response: http.ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    if (!isSigned('job', SECRET, body, request.headers.signature)) return void response.writeHead(401).end();
    const message = { path: request.url ?? '', ...JSON.parse(body.toString()) as { eventId: string } };
    received.push(message);
    const said = await answer(message, received);
    const { status = 200, body: text } = typeof said === 'number' ? { status: said, body: JSON.stringify({ eventId: message.eventId }) } : said;
    response.writeHead(status, { location: '/elsewhere' });
    for await (const part of typeof text === 'string' ? [text] : text) {
      if (response.destroyed) return;
      response.write(part);
    }
    response.end();
  };
  const server = http.createServer((request, response) => { respond(request, response).catch(() => response.destroy()); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${portOf(server)}/`, received };
}
const silence = () => new Promise<number>(() => undefined);

/** Collects what is logged. */
function openLog() {
  const lines: { level: string; attempts?: unknown; err?: unknown }[] = [];
  const log: Log = (level, _message, details) => { lines.push({ level, ...details }); };
  return { lines, log };
}

test('the worker ends only holds that are over, and then the berth is free', async (t) => {
  const { pool, worker, hold } = await setUp(t, 3);
  const [over, running, cancelled] = [await hold(0), await hold(), await hold()];
  await cancelBooking(pool, cancelled.id);
  assert.deepEqual(await expireHolds(worker), { ended: 1, more: true });
  assert.deepEqual([await statusOf(pool, over.id), await statusOf(pool, running.id), await statusOf(pool, cancelled.id)], ['expired', 'held', 'cancelled']);
  assert.equal((await hold()).berth, over.berth);
  assert.deepEqual(await expireHolds(worker), { ended: 0, more: false });
});

test('many holds that are over at once are ended a hundred at a time', async (t) => {
  const { pool, worker, train } = await setUp(t, 101);
  await holdBerths(pool, train);
  assert.deepEqual(await expireHolds(worker), { ended: 100, more: true });
  assert.deepEqual(await expireHolds(worker), { ended: 1, more: true });
});

test('the worker does not wait for a hold that somebody is changing, and ends the others', async (t) => {
  const { pool, worker, hold } = await setUp(t, 2);
  const [busy, other] = [await hold(0), await hold(0)];
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query('SELECT FROM bookings WHERE id = $1 FOR UPDATE', [busy.id]);
    assert.deepEqual(await expireHolds(worker), { ended: 1, more: true }); // Would fail after 2 seconds if it waited.
    await rival.query('ROLLBACK');
  }, DATABASE);
  assert.equal(await statusOf(pool, other.id), 'expired');
  assert.deepEqual(await expireHolds(worker), { ended: 1, more: true });
});

test('I2, I6: a payment that races with the worker either confirms, or the hold expires and the money goes back', async (t) => {
  const ROUNDS = 60;
  const { pool, worker, hold } = await setUp(t, ROUNDS);
  let paying = true;
  const ending = (async () => { while (paying) await expireHolds(worker); })();
  const outcomes = { confirmed: 0, expired: 0 };
  await Promise.all(Array.from({ length: 6 }, async (_, lane) => {
    for (let round = lane; round < ROUNDS; round += 6) {
      const { id, farePaise = 0 } = await hold(0.1);
      await sleep(Math.random() * 200);
      const paymentId = randomUUID();
      const confirmed = await recordPayment(pool, { paymentId, bookingId: id, amountPaise: farePaise }) === 'confirmed';
      const status = confirmed ? 'confirmed' : 'expired';
      for (const giveUp = Date.now() + 2_000; await statusOf(pool, id) !== status;) assert.ok(Date.now() < giveUp, `not ${status} in the end`);
      const { rows } = await pool.query('SELECT kind, payment_id FROM outbox WHERE booking_id = $1', [id]);
      assert.deepEqual(rows, [status === 'confirmed' ? { kind: 'booking_confirmed', payment_id: null } : { kind: 'refund', payment_id: paymentId }]);
      outcomes[status] += 1;
    }
  })).finally(() => { paying = false; });
  await ending;
  t.diagnostic(JSON.stringify(outcomes));
  assert.ok(outcomes.confirmed > 5 && outcomes.expired > 5, JSON.stringify(outcomes)); // Otherwise the deadline was never close.
});

test('messages and a refund arrive with what the other program needs, and are not sent again', async (t) => {
  const { pool, worker, confirm } = await setUp(t);
  const { id, paymentId, amountPaise } = await confirm();
  await cancelBooking(pool, id);
  const { url, received } = await openOutside(t);
  const { log, lines } = openLog();
  await sendAll(worker, url, log);
  assert.deepEqual(received.map((each) => ({ ...each, eventId: undefined })).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)), [
    { path: '/passenger-messages', eventId: undefined, kind: 'booking_cancelled', bookingId: id, passengerName: 'Asha' },
    { path: '/passenger-messages', eventId: undefined, kind: 'booking_confirmed', bookingId: id, passengerName: 'Asha' },
    { path: '/refunds', eventId: undefined, paymentId, amountPaise },
  ]);
  assert.equal(await openJobs(pool), 0);
  assert.deepEqual(lines, []);
});

/** Holds every berth of a train with one part, until now. */
async function holdBerths(pool: Pool, train: string): Promise<void> {
  await pool.query(`INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
    SELECT $1, r.id, b.id, 0, 1, 'Asha', gen_random_uuid(), 'held', now() FROM runs r JOIN berths b USING (train_number) WHERE train_number = $1`, [train]);
}

/** The name of a train's only class in Resting. */
async function lineOf(pool: Pool, train: string): Promise<string> {
  const { rows: [run] } = await pool.query<{ id: number }>('SELECT id FROM runs WHERE train_number = $1', [train]);
  return `${run?.id} SL`;
}

/** Lets the rests pass, tries again, and returns for how many seconds the class rests now. */
async function nextRest(worker: Pool, resting: Resting): Promise<number> {
  for (const each of resting.values()) each.until = 0;
  const start = performance.now();
  assert.deepEqual(await expireHolds(worker, resting), { ended: 0, more: true });
  assert.deepEqual(await expireHolds(worker, resting), { ended: 0, more: false }); // It is not even looked at.
  return Math.round(([...resting.values()][0]?.until ?? 0) - start) / 1_000;
}

test('I2: classes whose holds cannot be ended never hold up the other trains, and are ended once that is possible again', async (t) => {
  const { pool, train, hold } = await setUp(t);
  const others = [await addTrain({ stations: ['A', 'B'], berths: 1 }, DATABASE), await addTrain({ stations: ['A', 'B'], berths: 1 }, DATABASE)];
  const stuck = [await hold(0)];
  const holdOn = async (number: string | undefined) => {
    const booking = await book(pool, { train: number ?? '', date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Ravi' }, randomUUID(), { holdSeconds: 0 });
    assert.ok(typeof booking === 'object');
    return booking;
  };
  stuck.push(await holdOn(others[0]));
  const free = await holdOn(others[1]); // Over for the shortest time, so it comes last.
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query("SELECT take_turn(id, 'SL') FROM runs WHERE train_number = ANY ($1)", [[train, others[0]]]);
    startWorker(t, 'http://127.0.0.1:1');
    // Each of the two costs two seconds once.
    for (const giveUp = Date.now() + 8_000; await statusOf(pool, free.id) !== 'expired'; await sleep(20)) assert.ok(Date.now() < giveUp, 'the other train had to wait');
    assert.deepEqual(await Promise.all(stuck.map(({ id }) => statusOf(pool, id))), ['held', 'held']);
    await rival.query('ROLLBACK');
  }, DATABASE);
  for (const giveUp = Date.now() + 10_000; (await Promise.all(stuck.map(({ id }) => statusOf(pool, id)))).includes('held'); await sleep(20)) {
    assert.ok(Date.now() < giveUp, 'the two trains were forgotten');
  }
});

test('a class whose holds were ended by somebody else is as good as new after its rest', async (t) => {
  const { worker, hold } = await setUp(t);
  const { id } = await hold(0);
  const resting = new Resting();
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query('SELECT FROM bookings WHERE id = $1 FOR UPDATE', [id]);
    assert.deepEqual(await expireHolds(worker, resting), { ended: 0, more: true });
    await rival.query('ROLLBACK');
  }, DATABASE);
  assert.deepEqual(await expireHolds(worker), { ended: 1, more: true }); // The other worker, which has a list of its own.
  assert.deepEqual(await expireHolds(worker, resting), { ended: 0, more: false });
  assert.equal(resting.size, 1); // It still rests, so nobody has looked whether there is something left to end.
  for (const each of resting.values()) each.until = 0;
  assert.deepEqual(await expireHolds(worker, resting), { ended: 0, more: false });
  assert.equal(resting.size, 0);
});

test('a class that keeps failing rests longer and longer, up to a minute, and is as good as new once it works', async (t) => {
  const { worker, train, hold } = await setUp(t);
  await hold(0);
  const impatient = createPool(appDatabase(DATABASE, 'booking_worker'), { statement: 100 });
  t.after(() => impatient.end());
  const resting = new Resting();
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query("SELECT take_turn(id, 'SL') FROM runs WHERE train_number = $1", [train]);
    assert.deepEqual(await expireHolds(impatient, resting), { ended: 0, more: true }); // All classes together. It does not know yet which one it was.
    assert.equal(resting.size, 0);
    for (const expected of [1, 2, 4, 8, 16, 32, 60, 60]) {
      const seconds = await nextRest(impatient, resting);
      assert.ok(seconds >= expected && seconds < expected + 1, `${seconds} instead of ${expected}`);
    }
    await rival.query('ROLLBACK');
  }, DATABASE);
  for (const each of resting.values()) each.until = 0;
  assert.deepEqual(await expireHolds(worker, resting), { ended: 1, more: true });
  assert.deepEqual([...resting.values()].map(({ failures }) => failures), [0]); // Only one hold was tried, so it still looks whether there are more.
  assert.deepEqual(await expireHolds(worker, resting), { ended: 0, more: false });
  assert.equal(resting.size, 0);
});

test('a class whose holds somebody else is changing is looked at again after a second, however often that happens', async (t) => {
  const { worker, hold } = await setUp(t);
  const { id } = await hold(0);
  const resting = new Resting();
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query('SELECT FROM bookings WHERE id = $1 FOR UPDATE', [id]);
    for (let round = 0; round < 4; round += 1) {
      const seconds = await nextRest(worker, resting);
      assert.ok(seconds >= 1 && seconds < 2, `${seconds} in round ${round}`);
    }
    await rival.query('ROLLBACK');
  }, DATABASE);
});

test('I2: a class that fails costs the others one round, and then many trains are done together again', async (t) => {
  const { pool, train, hold } = await setUp(t);
  const impatient = createPool(appDatabase(DATABASE, 'booking_worker'), { statement: 300 });
  t.after(() => impatient.end());
  const others = await Promise.all(Array.from({ length: 12 }, () => addTrain({ stations: ['A', 'B'], berths: 2 }, DATABASE)));
  const holdOnAll = () => Promise.all(others.map((number) =>
    book(pool, { train: number, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Ravi' }, randomUUID(), { holdSeconds: 0 })));
  await hold(0);
  await holdOnAll();
  const resting = new Resting();
  const ended: number[] = [];
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query("SELECT take_turn(id, 'SL') FROM runs WHERE train_number = $1", [train]);
    for (let more = true; more;) {
      const round = await expireHolds(impatient, resting);
      ended.push(round.ended);
      more = round.more;
    }
    // One failure of all together, one of the class by itself, one round for each other train, and one that finds nothing left.
    assert.deepEqual(ended.filter((each) => each > 0), others.map(() => 1), JSON.stringify(ended));
    assert.equal(ended.length, others.length + 3, JSON.stringify(ended));
    assert.ok(resting.oneByOneUntil < performance.now() + 1_000); // The one that failed is found, so this is soon over.
    await holdOnAll();
    resting.oneByOneUntil = 0; // Lets the time pass.
    for (const each of resting.values()) each.until = 0; // Also its rest is over, and it must not spoil the round of the others.
    assert.deepEqual(await expireHolds(impatient, resting), { ended: others.length, more: true });
    await rival.query('ROLLBACK');
  }, DATABASE);
});

/** Trains on which a hold ends in every round, as in a rush that never pauses. */
async function setUpRush(pool: Pool): Promise<{ size: number; hold: () => Promise<unknown> }> {
  const trains = await Promise.all(Array.from({ length: 5 }, () => addTrain({ stations: ['A', 'B'], berths: 1 }, DATABASE)));
  return { size: trains.length, hold: () => Promise.all(trains.map((train) => holdBerths(pool, train))) };
}

test('I2: a class that has failed is tried again soon after its rest, also while holds of other trains keep ending', async (t) => {
  const { pool, train, hold } = await setUp(t);
  const impatient = createPool(appDatabase(DATABASE, 'booking_worker'), { statement: 100 });
  t.after(() => impatient.end());
  const others = await setUpRush(pool);
  const { id } = await hold(0);
  const resting = new Resting();
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query("SELECT take_turn(id, 'SL') FROM runs WHERE train_number = $1", [train]);
    for (let tries = 0; tries < 2; tries += 1) assert.deepEqual(await expireHolds(impatient, resting), { ended: 0, more: true }); // Together, then by itself.
    await rival.query('ROLLBACK');
  }, DATABASE);
  assert.deepEqual([...resting.values()].map(({ failures }) => failures), [1]);
  resting.oneByOneUntil = 0; // Lets the time pass.
  const start = performance.now();
  for (let ended = others.size; performance.now() - start < 4_000 && await statusOf(pool, id) === 'held';) {
    if (ended >= others.size) await others.hold(); // Otherwise the last ones are still held.
    ({ ended } = await expireHolds(impatient, resting));
  }
  assert.equal(await statusOf(pool, id), 'expired');
});

test('a class that has failed takes turns with the others, until it has nothing left to end', async (t) => {
  const { pool, worker, train, hold } = await setUp(t);
  const others = await setUpRush(pool);
  const { id } = await hold(0);
  const resting = new Resting([[await lineOf(pool, train), { failures: 1, until: 0, atOnce: 25 }]]);
  const next = async () => {
    resting.nextTry = 0; // Lets the time pass.
    for (const each of resting.values()) each.until = 0;
    return (await expireHolds(worker, resting)).ended;
  };
  await others.hold();
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query('SELECT FROM bookings WHERE id = $1 FOR UPDATE', [id]);
    assert.equal(await next(), others.size);
    await others.hold();
    assert.equal(await next(), 0); // Its turn, but somebody is changing its only hold.
    assert.equal(await next(), others.size);
    await rival.query('ROLLBACK');
  }, DATABASE);
  assert.deepEqual(await expireHolds(worker), { ended: 1, more: true }); // The other worker, which has a list of its own.
  await others.hold();
  assert.equal(await next(), 0); // Its turn again, with nothing left to end.
  assert.equal(resting.size, 0);
  assert.equal(await next(), others.size);
});

test('I2: classes that keep failing never take more than about a third of the time, and the others are still ended together', async (t) => {
  const { pool } = await setUp(t);
  const impatient = createPool(appDatabase(DATABASE, 'booking_worker'), { statement: 100 });
  t.after(() => impatient.end());
  const others = await setUpRush(pool);
  const blocked = await Promise.all(Array.from({ length: 6 }, () => addTrain({ stations: ['A', 'B'], berths: 1 }, DATABASE)));
  for (const train of blocked) await holdBerths(pool, train);
  const resting = new Resting(await Promise.all(blocked.map(async (train) => [await lineOf(pool, train), { failures: 1, until: 0, atOnce: 25 }] as const)));
  const rounds: { ended: number; took: number }[] = [];
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query("SELECT take_turn(id, 'SL') FROM runs WHERE train_number = ANY ($1)", [blocked]);
    for (const end = performance.now() + 3_000; performance.now() < end;) {
      if (rounds.at(-1)?.ended !== 0) await others.hold(); // After a failure, the last ones are still held.
      for (const each of resting.values()) each.until = Math.min(each.until, performance.now()); // The worst case: the rest of every one of them is always over.
      const start = performance.now();
      const { ended } = await expireHolds(impatient, resting);
      rounds.push({ ended, took: performance.now() - start });
    }
    await rival.query('ROLLBACK');
  }, DATABASE);
  const failed = rounds.filter(({ ended }) => ended === 0);
  const share = failed.reduce((sum, { took }) => sum + took, 0) / 3_000;
  t.diagnostic(`${failed.length} of ${rounds.length} rounds failed, and took ${Math.round(share * 100)}% of the time`);
  assert.ok(failed.length >= 3, 'they were not tried again');
  assert.ok(share < 0.45, `${share}`);
  assert.ok(rounds.every(({ ended }, i) => ended > 0 || rounds[i + 1]?.ended !== 0), 'two failures in a row');
  assert.ok(rounds.every(({ ended }) => ended === 0 || ended >= others.size), JSON.stringify(rounds.map(({ ended }) => ended))); // Never one class at a time, because nobody new has failed.
});

test('I2: holds of a class that take too long together are ended in smaller steps', async (t) => {
  const { pool, worker, train } = await setUp(t, 24);
  await holdBerths(pool, train);
  // Stands for a train with many stops, where one berth can serve many short journeys: every hold takes a tenth of a second.
  await asOwner((owner) => owner.query(`
    CREATE FUNCTION test_slow() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN PERFORM pg_sleep(0.1); RETURN NEW; END';
    CREATE TRIGGER test_slow BEFORE UPDATE ON bookings FOR EACH ROW EXECUTE FUNCTION test_slow()`), DATABASE);
  try {
    const resting = new Resting();
    resting.oneByOneUntil = Infinity;
    const ended: number[] = [];
    for (let more = true; more;) {
      for (const each of resting.values()) each.until = 0; // Lets the rests pass.
      const round = await expireHolds(worker, resting);
      ended.push(round.ended);
      more = round.more;
    }
    assert.deepEqual(ended, [0, 0, 6, 6, 6, 6, 0]); // 100 and 25 at once take longer than two seconds. After that it stays with what works.
    assert.equal(resting.size, 0);
  } finally {
    await asOwner((owner) => owner.query('DROP FUNCTION test_slow CASCADE'), DATABASE);
  }
});

test('a class that was blocked for a long time is soon done with many holds at once again', async (t) => {
  const { pool, worker, train } = await setUp(t, 101);
  await holdBerths(pool, train);
  const resting = new Resting([[await lineOf(pool, train), { failures: 9, until: 0, atOnce: 1 }]]);
  const ended: number[] = [];
  for (let more = true; more;) {
    const round = await expireHolds(worker, resting);
    ended.push(round.ended);
    more = round.more;
  }
  assert.deepEqual(ended, [1, 4, 16, 64, 16, 0]);
});

test('among classes that have failed, the one that should have had its turn the longest ago is first', async (t) => {
  const { pool, worker, train, hold } = await setUp(t);
  const other = await addTrain({ stations: ['A', 'B'], berths: 1 }, DATABASE);
  await hold(0); // Over for longer than the next one.
  await holdBerths(pool, other);
  const now = performance.now();
  const resting = new Resting([
    [await lineOf(pool, train), { failures: 7, until: now - 1_000, atOnce: 1 }], [await lineOf(pool, other), { failures: 1, until: now - 20_000, atOnce: 25 }],
  ]);
  assert.deepEqual(await expireHolds(worker, resting), { ended: 1, more: true });
  const { rows } = await pool.query("SELECT train_number FROM bookings WHERE status = 'expired'");
  assert.deepEqual(rows, [{ train_number: other }]);
});

test('I4: whoever gets a berth from the waitlist is told until when to pay for it', async (t) => {
  const { pool, worker, train, hold } = await setUp(t);
  await hold(0);
  const waiting = await book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Ravi', waitlist: true }, randomUUID());
  assert.ok(typeof waiting === 'object');
  assert.deepEqual(await expireHolds(worker), { ended: 1, more: true }); // The worker's own step also gives the berth away.
  const offered = await findBooking(pool, waiting.id);
  assert.equal(offered?.status, 'held');
  const { url, received } = await openOutside(t);
  await sendAll(worker, url);
  assert.deepEqual(received.map((each) => ({ ...each, eventId: undefined })), [
    { path: '/passenger-messages', eventId: undefined, kind: 'berth_offered', bookingId: waiting.id, passengerName: 'Ravi', payBefore: offered.holdExpiresAt },
  ]);
});

test('a job that is done is not sent again, even if its next try was already due by then', async (t) => {
  const { worker, confirm } = await setUp(t);
  await confirm();
  const { url, received } = await openOutside(t, async (_, all) => { // Due again, as if this answer had taken too long. Only once, so that the test ends.
    if (all.length === 1) await jobsAreDue(worker);
    return 200;
  });
  await sendAll(worker, url);
  assert.equal(received.length, 1);
});

test('a slow worker whose job was done by another one in the meantime leaves it as it is, without a false alarm', async (t) => {
  const { pool, worker, confirm } = await setUp(t);
  await confirm();
  const { log, lines } = openLog();
  const { url, received } = await openOutside(t, async (_, all) => {
    if (all.length === 1) { // The answer to the first worker takes so long that a second one does the whole job.
      await jobsAreDue(worker);
      await sendAll(worker, url, log);
    }
    return 200;
  });
  await sendAll(worker, url, log);
  assert.equal(received.length, 2);
  assert.equal(await openJobs(pool), 0);
  assert.deepEqual(lines, []);
});

test('a message that was delayed can be recognised as old, because the ids are in the order of the events', async (t) => {
  const { pool, worker, confirm } = await setUp(t);
  const { id } = await confirm();
  let working = false;
  const { url, received } = await openOutside(t, () => (working ? 200 : 500));
  await sendAll(worker, url);
  await cancelBooking(pool, id);
  working = true;
  received.length = 0;
  await sendAll(worker, url); // The confirmation has to wait for its next try, so the cancellation gets there first.
  await jobsAreDue(worker);
  await sendAll(worker, url);
  const messages = received.filter(({ path }) => path === '/passenger-messages');
  assert.deepEqual(messages.map(({ kind }) => kind), ['booking_cancelled', 'booking_confirmed']);
  assert.ok((messages[0]?.eventId ?? '') > (messages[1]?.eventId ?? ''));
});

test('a refund for a booking that does not exist, or that nobody can read, is sent as well', async (t) => {
  const { pool, worker } = await setUp(t);
  const paymentIds = [randomUUID(), randomUUID()].sort();
  for (const [i, bookingId] of [randomUUID(), 'unreadable'].entries()) await recordPayment(pool, { paymentId: paymentIds[i] ?? '', bookingId, amountPaise: 7 });
  const { url, received } = await openOutside(t);
  await sendAll(worker, url);
  assert.deepEqual(received.map((each) => [each.path, each.paymentId, each.amountPaise]).sort(), paymentIds.map((id) => ['/refunds', id, 7]));
});

const refund = (client: Pick<Pool, 'query'>, paymentId: string, bookingId: string) =>
  client.query("INSERT INTO outbox (kind, booking_id, payment_id) VALUES ('refund', $1, $2)", [bookingId, paymentId]);
const useFor = (client: Pick<Pool, 'query'>, paymentId: string, bookingId: string) =>
  client.query("UPDATE bookings SET status = 'confirmed', payment_id = $2 WHERE id = $1", [bookingId, paymentId]);

test('I6: a payment is never both used and refunded, whatever somebody writes into the tables', async (t) => {
  const { pool, worker, hold, confirm } = await setUp(t, 2);
  const used = await confirm();
  for (const bookingId of [used.id, randomUUID()]) await assert.rejects(refund(pool, used.paymentId, bookingId), /cannot be refunded/);

  const { id, farePaise = 0 } = await hold();
  const paymentId = randomUUID();
  await pool.query('INSERT INTO payments (id, booking_id, amount_paise) VALUES ($1, $2, $3)', [paymentId, id, farePaise]);
  await refund(pool, paymentId, id);
  await assert.rejects(useFor(pool, paymentId, id), /cannot confirm a booking/);

  // Even if the rules in the database were gone, the worker would not pay.
  await asOwner(async (owner) => {
    await owner.query('SET session_replication_role = replica'); // Switches them off for this connection.
    await useFor(owner, paymentId, id);
  }, DATABASE);
  const { url, received } = await openOutside(t);
  const { log, lines } = openLog();
  await sendAll(worker, url, log);
  assert.deepEqual(received.map(({ path }) => path), ['/passenger-messages']); // Of the first booking.
  assert.equal(lines.length, 1);
  assert.equal(await openJobs(pool), 1);
});

for (const mode of ['REPEATABLE READ', 'SERIALIZABLE']) {
  test(`I6: a payment is never both used and refunded in a ${mode} transaction either, which would not see what the other step did`, async (t) => {
    const { pool, hold } = await setUp(t);
    const { id, farePaise = 0 } = await hold();
    for (const [first, second] of [[refund, useFor], [useFor, refund]] as const) {
      const paymentId = randomUUID();
      await pool.query('INSERT INTO payments (id, booking_id, amount_paise) VALUES ($1, $2, $3)', [paymentId, id, farePaise]);
      const old = await pool.connect();
      try {
        await old.query(`BEGIN ISOLATION LEVEL ${mode}`);
        await old.query('SELECT FROM payments'); // From now on it sees this moment.
        await first(pool, paymentId, id);
        await assert.rejects(second(old, paymentId, id), /read committed/);
      } finally {
        await old.query('ROLLBACK');
        old.release();
      }
    }
  });
}

test('I6: a paid booking cannot be cancelled without its refund and a message, whoever does it, and there is only one of each', async (t) => {
  const { pool, confirm } = await setUp(t);
  const { id, paymentId } = await confirm();
  for (let i = 0; i < 2; i += 1) await pool.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [id]);
  const { rows } = await pool.query('SELECT kind, booking_id AS "bookingId", payment_id AS "paymentId" FROM outbox ORDER BY kind');
  assert.deepEqual(rows, [
    { kind: 'booking_cancelled', bookingId: id, paymentId: null }, { kind: 'booking_confirmed', bookingId: id, paymentId: null }, { kind: 'refund', bookingId: id, paymentId },
  ]);
});

test('the worker\'s database user can only let holds expire', async (t) => {
  const { pool, worker, hold, confirm } = await setUp(t, 3);
  const [paid, held, over] = [await confirm(), await hold(), await hold(0)];
  const change = (id: string, status: string) => worker.query('UPDATE bookings SET status = $2 WHERE id = $1', [id, status]);
  for (const { id } of [paid, held]) await assert.rejects(change(id, 'cancelled'), /only ends holds/);
  await assert.rejects(change(held.id, 'confirmed'), /permission denied/); // It may not even lock a payment.
  await change(over.id, 'cancelled'); // Too late for that, so it changes nothing.
  assert.equal(await statusOf(pool, over.id), 'held');
  await expireHolds(worker);
  assert.deepEqual([await statusOf(pool, paid.id), await statusOf(pool, held.id), await statusOf(pool, over.id)], ['confirmed', 'held', 'expired']);
});

for (const [name, first, second, error] of [
  ['a refund and then a booking', refund, useFor, /cannot confirm a booking/], ['a booking and then a refund', useFor, refund, /cannot be refunded/],
] as const) {
  test(`I6: ${name} that want the same payment at the same moment: only one of them gets it`, async (t) => {
    const { pool, hold } = await setUp(t);
    const { id, farePaise = 0 } = await hold();
    for (const end of ['ROLLBACK', 'COMMIT']) {
      const paymentId = randomUUID();
      await pool.query('INSERT INTO payments (id, booking_id, amount_paise) VALUES ($1, $2, $3)', [paymentId, id, farePaise]);
      await asOwner(async (rival) => {
        const { rows: [{ pid } = {}] } = await rival.query<{ pid?: number }>('SELECT pg_backend_pid() AS pid');
        await rival.query('BEGIN');
        await first(rival, paymentId, id);
        const waiting = second(pool, paymentId, id).then(() => 'done', (reason: Error) => reason.message);
        for (const giveUp = Date.now() + 1_500; ;) { // Without this, the two might never have met.
          const { rowCount } = await pool.query('SELECT FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [pid]);
          if (rowCount === 1) break;
          assert.ok(Date.now() < giveUp, 'the second one never had to wait');
        }
        await rival.query(end);
        if (end === 'COMMIT') assert.match(await waiting, error);
        else assert.equal(await waiting, 'done');
      }, DATABASE);
      if (end === 'ROLLBACK') await asOwner(async (owner) => { // Back to an unpaid hold.
        await owner.query("SET session_replication_role = replica; UPDATE bookings SET status = 'held', payment_id = NULL; TRUNCATE outbox");
      }, DATABASE);
    }
  });
}

test('two workers never take the same job at the same moment, and do not wait for each other', async (t) => {
  const { worker, confirm } = await setUp(t, 25);
  for (let i = 0; i < 25; i += 1) await confirm();
  const take = async (times: number) =>
    (await Promise.all(Array.from({ length: times }, () => takeJob(worker, 'message')))).flatMap((job) => job?.id ?? []);
  const taken = await asOwner(async (slow) => {
    await slow.query('BEGIN');
    // Another worker in the middle of taking the first three.
    const { rows } = await slow.query<{ id: string }>('SELECT id FROM outbox ORDER BY next_try_at LIMIT 3 FOR UPDATE');
    const ids = await take(20);
    await slow.query('ROLLBACK');
    assert.ok(rows.every(({ id }) => !ids.includes(id)));
    return ids;
  }, DATABASE);
  assert.equal(taken.length, 20);
  const rest = await take(8);
  assert.equal(rest.length, 5);
  assert.equal(new Set([...taken, ...rest]).size, 25);
  assert.deepEqual(await take(1), []); // They are not due again yet.
});

test('the wait for the next try doubles from 10 seconds up to 5 minutes, and a job is never given up', async (t) => {
  const { pool, worker, confirm } = await setUp(t);
  await confirm();
  const { url } = await openOutside(t, () => 500);
  const { log, lines } = openLog();
  const waits: number[] = [];
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    const { rows: [clock] } = await pool.query<{ now: Date }>('SELECT now() AS now');
    await sendAll(worker, url, log);
    const { rows: [job] } = await pool.query<{ wait: number }>(
      'SELECT extract(epoch FROM next_try_at - $1::timestamptz)::float AS wait FROM outbox', [clock?.now]);
    waits.push(Math.floor((job?.wait ?? 0) / 10) * 10); // A few milliseconds have passed in between.
    await jobsAreDue(worker);
  }
  assert.deepEqual(waits, [10, 20, 40, 80, 160, 300, 300, 300, 300, 300, 300, 300]);
  assert.deepEqual(lines.map(({ level }) => level), [...Array<string>(9).fill('warn'), 'error', 'error', 'error']);
  assert.equal(await openJobs(pool), 1);
});

test('a job with an impossible number of tries cannot exist, and one with the highest number does not hold up the others', async (t) => {
  const { pool, worker, confirm } = await setUp(t, 2);
  await confirm();
  for (const attempts of [-1, 1_000_001]) await assert.rejects(worker.query('UPDATE outbox SET attempts = $1', [attempts]), /check constraint/);
  await worker.query('UPDATE outbox SET attempts = 1000000');
  await confirm();
  const { url, received } = await openOutside(t);
  await sendAll(worker, url);
  assert.equal(received.length, 2);
  for (const change of ['done_at = NULL', 'next_try_at = now()', 'attempts = 0']) {
    await assert.rejects(worker.query(`UPDATE outbox SET ${change}`), /done cannot be changed/, change);
  }
  assert.equal(await openJobs(pool), 0);
});

test('only an answer that names the job counts: errors, other addresses, silence and a program that is off all lead to another try', async (t) => {
  const { pool, worker, confirm } = await setUp(t);
  await confirm();
  const { log, lines } = openLog();
  const endless = async function* () { for (;;) { yield ' '; await sleep(20); } };
  const answers: (Answer | Promise<Answer>)[] = [
    // 307 asks for the same request again, at another address.
    500, 404, 307, silence(), { body: '' }, { body: '<h1>Welcome SECRET</h1>' }, { body: 'null' }, { body: JSON.stringify({ eventId: randomUUID() }) },
    { body: ' '.repeat(5_000) }, { body: endless() },
  ];
  const { url, received } = await openOutside(t, () => answers.shift() ?? 200);
  await sendAll(worker, 'http://127.0.0.1:1/', log); // Nothing listens there.
  for (let left = answers.length; left > 0; left -= 1) {
    await jobsAreDue(worker);
    await sendAll(worker, url, log, 300);
    assert.equal(await openJobs(pool), 1, `after ${received.length}`);
  }
  assert.equal(lines.length, 11);
  assert.doesNotMatch(lines.map(({ err }) => String(err)).join(), /SECRET/); // Whatever a wrong address may tell us.
  assert.match(String(lines[9]?.err), /too long/);
  await jobsAreDue(worker);
  await sendAll(worker, url, log);
  assert.equal(await openJobs(pool), 0);
  assert.equal(new Set(received.map(({ eventId }) => eventId)).size, 1); // Always the same id.
  assert.ok(received.every(({ path }) => path === '/passenger-messages'));
});

for (const [name, silent] of [
  ['a hundred refunds that get no answer', (_: Received[], { path }: Received) => path === '/refunds'],
  ['a message that gets no answer', (all: Received[], { eventId }: Received) => eventId === all.find(({ path }) => path !== '/refunds')?.eventId],
] as const) {
  test(`${name} must not hold up the other messages`, async (t) => {
    const { pool, confirm } = await setUp(t, 21);
    const { url, received } = await openOutside(t, (message, all) => (silent(all, message) ? silence() : 200));
    await pool.query(`WITH paid AS (INSERT INTO payments (id, amount_paise) SELECT gen_random_uuid(), 7 FROM generate_series(1, 100) RETURNING id)
      INSERT INTO outbox (kind, payment_id) SELECT 'refund', id FROM paid`);
    await confirm();
    startWorker(t, url);
    const messages = () => received.filter(({ path }) => path !== '/refunds');
    await until('the worker to start', () => messages().length > 0);
    const start = Date.now();
    for (let i = 0; i < 20; i += 1) await confirm();
    await until('all messages', () => new Set(messages().map(({ eventId }) => eventId)).size === 21);
    assert.ok(Date.now() - start < 4_000, `${Date.now() - start} ms`); // Less than one silent job takes.
  });
}

test('the work is repeated after a pause, at once if there is more, later after an error, and a round that hangs is noticed', async () => {
  const { log, lines } = openLog();
  const stop = new AbortController();
  const starts: number[] = [];
  let hung = 0;
  const rounds = [() => Promise.resolve(true), () => Promise.resolve(false), () => Promise.reject(new Error('no database')),
    () => sleep(400, false), () => { stop.abort(); return Promise.resolve(false); }];
  await repeat('testing', () => { starts.push(performance.now()); return rounds[starts.length - 1]?.() ?? Promise.resolve(false); },
    { log, stop: stop.signal, onHang: () => { hung += 1; }, pause: 200, pauseAfterError: 600, hangsAfter: 300 });
  const waits = starts.slice(1).map((start, i) => start - (starts[i] ?? 0));
  assert.equal(starts.length, 5); // Nothing after the stop.
  assert.ok((waits[0] ?? 0) < 150 && (waits[1] ?? 0) >= 190 && (waits[2] ?? 0) >= 590, JSON.stringify(waits));
  assert.equal(hung, 1); // Only the fourth round, not the pauses.
  assert.equal(lines.length, 2);
});

/** The real program, as Docker would start it. Windows cannot deliver SIGTERM to a process, so a message makes it raise that itself. */
function startWorker(t: TestContext, outsideUrl: string, databaseUrl = appDatabase(DATABASE, 'booking_worker'), healthFile = '') {
  const raiseSignals = 'process.on("message", (name) => process.emit(name)); process.channel.unref();';
  const child = fork(fileURLToPath(new URL('../src/worker.ts', import.meta.url)), {
    env: { ...process.env, DATABASE_URL: databaseUrl, OUTSIDE_URL: outsideUrl, OUTSIDE_SECRET: SECRET, HEALTH_FILE: healthFile },
    execArgv: ['--import', `data:text/javascript,${encodeURIComponent(raiseSignals)}`],
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  t.after(() => child.kill('SIGKILL'));
  let log = '';
  child.stdout?.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  return { child, exited: once(child, 'exit'), log: () => log };
}

test('a worker that is killed between sending and noting loses nothing: the next one sends the job again, with the same id', async (t) => {
  const { pool, worker, confirm } = await setUp(t);
  await confirm();
  let answerNow = false; // The first message arrives, but its answer never does.
  const { url, received } = await openOutside(t, () => (answerNow ? 200 : new Promise<number>(() => undefined)));
  const first = startWorker(t, url);
  await until('the first worker to send the message', () => received.length === 1);
  first.child.kill('SIGKILL');
  await first.exited;
  assert.equal(await openJobs(pool), 1);

  answerNow = true;
  await jobsAreDue(worker);
  const second = startWorker(t, url);
  await until('the second worker to send it again', () => received.length === 2);
  assert.equal(received[0]?.eventId, received[1]?.eventId);
  second.child.send('SIGTERM');
  assert.deepEqual(await second.exited, [0, null]);
  assert.equal(await openJobs(pool), 0);
});

test('a worker that is told to stop finishes the job in progress, starts no other, and exits', async (t) => {
  const { pool, hold, confirm } = await setUp(t, 3);
  await confirm();
  let answer: (status: number) => void = () => undefined;
  const { url, received } = await openOutside(t, () => new Promise<number>((resolve) => { answer = resolve; }));
  const { child, exited, log } = startWorker(t, url);
  await until('the message to be sent', () => received.length === 1);
  child.send('SIGTERM');
  await until('the worker to notice', () => log().includes('SIGTERM received'));
  await confirm();
  const { id } = await hold(0);
  answer(200);
  assert.deepEqual(await exited, [0, null]);
  assert.equal(received.length, 1);
  assert.equal(await openJobs(pool), 1);
  assert.equal(await statusOf(pool, id), 'held'); // Left for the next worker.
  assert.match(log(), /worker stopped/);
});

test('the worker ends a hold about a second after its deadline, also when a thousand end at the same moment', async (t) => {
  const { pool, train } = await setUp(t, 1_100);
  // The first hundred end one after another within three seconds, and all others together, a second later.
  await pool.query(`INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
    SELECT $1, r.id, b.id, 0, 1, 'Asha', gen_random_uuid(), 'held', now() + make_interval(secs => 1 + least(b.number * 0.03, 4))
    FROM runs r JOIN berths b USING (train_number) WHERE train_number = $1`, [train]);
  startWorker(t, 'http://127.0.0.1:1');
  const late = { spread: new Map<string, number>(), together: new Map<string, number>() };
  for (const giveUp = Date.now() + 15_000; late.spread.size + late.together.size < 1_100; await sleep(10)) {
    assert.ok(Date.now() < giveUp, 'not all holds were ended');
    const { rows } = await pool.query<{ id: string; number: number; late: number }>(`
      SELECT k.id, b.number, extract(epoch FROM clock_timestamp() - hold_expires_at)::float AS late
      FROM bookings k JOIN berths b ON b.id = k.berth_id WHERE status = 'expired'`);
    for (const row of rows) {
      const group = row.number <= 100 ? late.spread : late.together;
      if (!group.has(row.id)) group.set(row.id, row.late);
    }
  }
  for (const [name, group] of Object.entries(late)) {
    const sorted = [...group.values()].sort((a, b) => a - b);
    const at = (share: number) => (sorted[Math.ceil(sorted.length * share) - 1] ?? NaN).toFixed(2);
    t.diagnostic(`${name}: ${sorted.length} holds, half of them ended within ${at(0.5)} s of the deadline, all within ${at(1)} s`);
    assert.ok(Number(at(1)) < 4, name); // A busy laptop needs some room.
  }
});

test('a slow program does not keep berths blocked', async (t) => {
  const { pool, hold, confirm } = await setUp(t, 2);
  await confirm();
  const { url, received } = await openOutside(t, () => new Promise<number>(() => undefined));
  startWorker(t, url);
  await until('the message to be sent', () => received.length === 1);
  const { id } = await hold(0);
  for (const giveUp = Date.now() + 3_000; await statusOf(pool, id) !== 'expired';) assert.ok(Date.now() < giveUp, 'the hold was not ended');
});

test('a worker survives a database that is not ready, and one that goes away, and leaves its sign of life only while the database answers', async (t) => {
  const { confirm } = await setUp(t, 2);
  const { url, received } = await openOutside(t);
  const wire = await openWire(t);
  const databaseUrl = new URL(appDatabase(DATABASE, 'booking_worker'));
  databaseUrl.host = new URL(wire.url).host;
  wire.refuse(true);
  const folder = await mkdtemp(path.join(tmpdir(), 'worker-'));
  t.after(() => rm(folder, { recursive: true }));
  const healthFile = path.join(folder, 'healthy');
  const { child, exited, log } = startWorker(t, url, databaseUrl.href, healthFile);
  await until('the worker to fail', () => log().includes('sending a message failed'));
  assert.equal(existsSync(healthFile), false);
  await confirm();
  wire.refuse(false);
  await until('the first message', () => received.length === 1);
  await until('the sign of life', () => existsSync(healthFile));
  wire.cut();
  await confirm();
  await until('the second message', () => received.length === 2);
  assert.equal(child.exitCode, null);
  assert.doesNotMatch(log(), /local-only-worker|between-the-worker/); // The password and the secret.
  child.send('SIGTERM');
  assert.deepEqual(await exited, [0, null]);
});
