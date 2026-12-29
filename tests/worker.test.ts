// Holds end on time (I2), and every message and refund arrives at least once, whatever dies on the way (0018, 0019).
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { book, cancelBooking, type Booking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { doJobs, expireHolds, takeJobs, type Log } from '../src/jobs.ts';
import { recordPayment } from '../src/payments.ts';
import { repeat } from '../src/repeat.ts';
import { openWire, portOf, until } from './adversarial/support.ts';
import { appDatabase } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

// Its own, because the worker ends every hold and takes every job that it finds. The tests in this file run one after another.
const DATABASE = 'booking_test_worker';

async function setUp(t: TestContext, berths = 1) {
  const pool = createPool(appDatabase(DATABASE));
  t.after(() => pool.end());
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
  return { pool, train, hold, confirm };
}

const statusOf = async (pool: Pool, id: string) =>
  (await pool.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [id])).rows[0]?.status;
const openJobs = async (pool: Pool) => (await pool.query('SELECT FROM outbox WHERE done_at IS NULL')).rowCount;
/** Lets the time pass that a job has to wait for its next try. */
const jobsAreDue = (pool: Pool) => pool.query('UPDATE outbox SET next_try_at = now() WHERE done_at IS NULL');

interface Received { path: string; eventId: string; [field: string]: unknown }

/** The programs that receive messages and refunds. The test decides what they answer, and when. */
async function openOutside(t: TestContext, answer: (received: Received, all: Received[]) => number | Promise<number> = () => 200) {
  const received: Received[] = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      const message = { path: request.url ?? '', ...JSON.parse(body) as { eventId: string } };
      received.push(message);
      void Promise.resolve(answer(message, received)).then((status) => {
        response.writeHead(status, { location: '/elsewhere' });
        response.end('{}');
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${portOf(server)}`, received };
}

/** Collects what is logged. */
function openLog() {
  const lines: { level: string; attempts?: unknown }[] = [];
  const log: Log = (level, _message, details) => { lines.push({ level, ...details }); };
  return { lines, log };
}

test('the worker ends only holds that are over, and then the berth is free', async (t) => {
  const { pool, hold } = await setUp(t, 3);
  const [over, running, cancelled] = [await hold(0), await hold(), await hold()];
  await cancelBooking(pool, cancelled.id);
  assert.deepEqual(await expireHolds(pool), { ended: 1, more: false });
  assert.deepEqual([await statusOf(pool, over.id), await statusOf(pool, running.id), await statusOf(pool, cancelled.id)], ['expired', 'held', 'cancelled']);
  assert.equal((await hold()).berth, over.berth);
  assert.deepEqual(await expireHolds(pool), { ended: 0, more: false });
});

test('many holds that are over at once are ended a hundred at a time', async (t) => {
  const { pool, train } = await setUp(t, 101);
  await pool.query(`INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
    SELECT $1, r.id, b.id, 0, 1, 'Asha', gen_random_uuid(), 'held', now() FROM runs r JOIN berths b USING (train_number) WHERE train_number = $1`, [train]);
  assert.deepEqual(await expireHolds(pool), { ended: 100, more: true });
  assert.deepEqual(await expireHolds(pool), { ended: 1, more: false });
});

test('the worker does not wait for a hold that somebody is changing, and ends the others', async (t) => {
  const { pool, hold } = await setUp(t, 2);
  const [busy, other] = [await hold(0), await hold(0)];
  await asOwner(async (rival) => {
    await rival.query('BEGIN');
    await rival.query('SELECT FROM bookings WHERE id = $1 FOR UPDATE', [busy.id]);
    assert.deepEqual(await expireHolds(pool), { ended: 1, more: false }); // Would fail after 2 seconds if it waited.
    await rival.query('ROLLBACK');
  }, DATABASE);
  assert.equal(await statusOf(pool, other.id), 'expired');
  assert.deepEqual(await expireHolds(pool), { ended: 1, more: false });
});

test('I2, I6: a payment that races with the worker either confirms, or the hold expires and the money goes back', async (t) => {
  const ROUNDS = 60;
  const { pool, hold } = await setUp(t, ROUNDS);
  let paying = true;
  const ending = (async () => { while (paying) await expireHolds(pool); })();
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

test('a message and a refund arrive with what the other program needs, and are not sent again', async (t) => {
  const { pool, confirm } = await setUp(t);
  const { id, paymentId, amountPaise } = await confirm();
  await cancelBooking(pool, id);
  const { url, received } = await openOutside(t);
  const { log, lines } = openLog();
  assert.equal(await doJobs(pool, url, log), false);
  const sent = new Map(received.map(({ eventId, ...rest }) => [rest.path, { rest, eventId }]));
  assert.deepEqual(sent.get('/passenger-messages')?.rest,
    { path: '/passenger-messages', kind: 'booking_confirmed', bookingId: id, passengerName: 'Asha' });
  assert.deepEqual(sent.get('/refunds')?.rest, { path: '/refunds', paymentId, amountPaise });
  assert.equal(new Set(received.map(({ eventId }) => eventId)).size, 2);
  assert.equal(await openJobs(pool), 0);
  await pool.query('UPDATE outbox SET next_try_at = now()'); // Even if their time came again.
  await doJobs(pool, url, log);
  assert.equal(received.length, 2);
  assert.deepEqual(lines, []);
});

test('a refund for a booking that does not exist, or that nobody can read, is sent as well', async (t) => {
  const { pool } = await setUp(t);
  const paymentIds = [randomUUID(), randomUUID()].sort();
  for (const [i, bookingId] of [randomUUID(), 'unreadable'].entries()) await recordPayment(pool, { paymentId: paymentIds[i] ?? '', bookingId, amountPaise: 7 });
  const { url, received } = await openOutside(t);
  await doJobs(pool, url, openLog().log);
  assert.deepEqual(received.map((each) => [each.path, each.paymentId, each.amountPaise]).sort(), paymentIds.map((id) => ['/refunds', id, 7]));
});

test('I6: a payment that a booking is using is never refunded, whatever somebody writes into the outbox', async (t) => {
  const { pool, hold, confirm } = await setUp(t, 2);
  const refund = (paymentId: string, bookingId: string) =>
    pool.query("INSERT INTO outbox (kind, booking_id, payment_id) VALUES ('refund', $1, $2)", [bookingId, paymentId]);
  const used = await confirm();
  for (const bookingId of [used.id, randomUUID()]) await assert.rejects(refund(used.paymentId, bookingId), /cannot be refunded/);

  // The other way round: first the refund, and then a booking takes the payment. Our own code never does this.
  const { id, farePaise = 0 } = await hold();
  const paymentId = randomUUID();
  await pool.query('INSERT INTO payments (id, booking_id, amount_paise) VALUES ($1, $2, $3)', [paymentId, id, farePaise]);
  await refund(paymentId, id);
  await pool.query("UPDATE bookings SET status = 'confirmed', payment_id = $2 WHERE id = $1", [id, paymentId]);
  const { url, received } = await openOutside(t);
  const { log, lines } = openLog();
  await doJobs(pool, url, log);
  assert.deepEqual(received.map(({ path }) => path), ['/passenger-messages']); // Of the first booking.
  assert.equal(lines.length, 1);
  assert.equal(await openJobs(pool), 1);
});

test('two workers never take the same job at the same moment, and do not wait for each other', async (t) => {
  const { pool, confirm } = await setUp(t, 25);
  for (let i = 0; i < 25; i += 1) await confirm();
  const taken = await asOwner(async (slow) => {
    await slow.query('BEGIN');
    // Another worker in the middle of taking the first three.
    const { rows } = await slow.query<{ id: string }>('SELECT id FROM outbox ORDER BY next_try_at LIMIT 3 FOR UPDATE');
    const ids = (await Promise.all([takeJobs(pool), takeJobs(pool)])).flat().map(({ id }) => id);
    await slow.query('ROLLBACK');
    assert.ok(rows.every(({ id }) => !ids.includes(id)));
    return ids;
  }, DATABASE);
  assert.equal(taken.length, 20);
  const rest = (await takeJobs(pool)).map(({ id }) => id);
  assert.equal(rest.length, 5);
  assert.equal(new Set([...taken, ...rest]).size, 25);
  assert.deepEqual(await takeJobs(pool), []); // They are not due again yet.
});

test('the wait for the next try doubles from 10 seconds up to 5 minutes, and a job is never given up', async (t) => {
  const { pool, confirm } = await setUp(t);
  await confirm();
  const { url } = await openOutside(t, () => 500);
  const { log, lines } = openLog();
  const waits: number[] = [];
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    const { rows: [clock] } = await pool.query<{ now: Date }>('SELECT now() AS now');
    await doJobs(pool, url, log);
    const { rows: [job] } = await pool.query<{ wait: number }>(
      'SELECT extract(epoch FROM next_try_at - $1::timestamptz)::float AS wait FROM outbox', [clock?.now]);
    waits.push(Math.floor((job?.wait ?? 0) / 10) * 10); // A few milliseconds have passed in between.
    await jobsAreDue(pool);
  }
  assert.deepEqual(waits, [10, 20, 40, 80, 160, 300, 300, 300, 300, 300, 300, 300]);
  assert.deepEqual(lines.map(({ level }) => level), [...Array<string>(9).fill('warn'), 'error', 'error', 'error']);
  assert.equal(await openJobs(pool), 1);
});

test('only a clear yes counts: errors, other addresses, silence and a program that is off all lead to another try', async (t) => {
  const { pool, confirm } = await setUp(t);
  await confirm();
  const { log, lines } = openLog();
  const answers = [500, 404, 302, new Promise<number>(() => undefined)];
  const { url, received } = await openOutside(t, () => answers.shift() ?? 200);
  await doJobs(pool, 'http://127.0.0.1:1', log); // Nothing listens there.
  for (let left = answers.length; left > 0; left -= 1) {
    await jobsAreDue(pool);
    await doJobs(pool, url, log, 300);
    assert.equal(await openJobs(pool), 1);
  }
  assert.equal(lines.length, 5);
  await jobsAreDue(pool);
  await doJobs(pool, url, log);
  assert.equal(await openJobs(pool), 0);
  assert.equal(new Set(received.map(({ eventId }) => eventId)).size, 1); // Always the same id.
});

test('the jobs of one round are sent at the same moment, so a slow program does not hold up the others', async (t) => {
  const { pool, confirm } = await setUp(t, 10);
  for (let i = 0; i < 10; i += 1) await confirm();
  let allHere: () => void = () => undefined;
  const together = new Promise<void>((resolve) => { allHere = resolve; });
  const { url } = await openOutside(t, async (_, all) => { // Nobody gets an answer before all ten have arrived.
    if (all.length === 10) allHere();
    await together;
    return 200;
  });
  assert.equal(await doJobs(pool, url, openLog().log, 2_000), true); // There may be more.
  assert.equal(await openJobs(pool), 0);
});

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
function startWorker(t: TestContext, outsideUrl: string, databaseUrl = appDatabase(DATABASE)) {
  const raiseSignals = 'process.on("message", (name) => process.emit(name)); process.channel.unref();';
  const child = fork(fileURLToPath(new URL('../src/worker.ts', import.meta.url)), {
    env: { ...process.env, DATABASE_URL: databaseUrl, OUTSIDE_URL: outsideUrl },
    execArgv: ['--import', `data:text/javascript,${encodeURIComponent(raiseSignals)}`],
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  t.after(() => child.kill('SIGKILL'));
  let log = '';
  child.stdout?.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  return { child, exited: once(child, 'exit'), log: () => log };
}

test('a worker that is killed between sending and noting loses nothing: the next one sends the job again, with the same id', async (t) => {
  const { pool, confirm } = await setUp(t);
  await confirm();
  let answerNow = false; // The first message arrives, but its answer never does.
  const { url, received } = await openOutside(t, () => (answerNow ? 200 : new Promise<number>(() => undefined)));
  const first = startWorker(t, url);
  await until('the first worker to send the message', () => received.length === 1);
  first.child.kill('SIGKILL');
  await first.exited;
  assert.equal(await openJobs(pool), 1);

  answerNow = true;
  await jobsAreDue(pool);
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

test('a worker survives a database that is not ready, and one that goes away', async (t) => {
  const { confirm } = await setUp(t, 2);
  const { url, received } = await openOutside(t);
  const wire = await openWire(t);
  const databaseUrl = new URL(wire.url);
  databaseUrl.pathname = DATABASE;
  wire.refuse(true);
  const { child, exited, log } = startWorker(t, url, databaseUrl.href);
  await until('the worker to fail', () => log().includes('sending jobs failed'));
  await confirm();
  wire.refuse(false);
  await until('the first message', () => received.length === 1);
  wire.cut();
  await confirm();
  await until('the second message', () => received.length === 2);
  assert.equal(child.exitCode, null);
  assert.doesNotMatch(log(), /local-only-app/); // The password.
  child.send('SIGTERM');
  assert.deepEqual(await exited, [0, null]);
});
