// One payment confirms at most one booking (I3), and a payment that cannot be used is always refunded (I6).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import type { Client } from 'pg';
import { buildApp } from '../src/app.ts';
import { book, cancelBooking, type Booking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { signMessage } from '../src/payment-signature.ts';
import type { Payment } from '../src/payments.ts';
import { DATABASE_URL, PAYMENT_SECRET, allFrom, sendPayment } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const NOW = () => Math.floor(Date.now() / 1000);

async function setUp(t: TestContext, berths = 1) {
  const pool = createPool(DATABASE_URL);
  const lines: string[] = [];
  const stream = { write: (line: string) => { lines.push(line); } };
  const app = buildApp({ queue: false, pools: allFrom(pool), logger: { level: 'info', stream }, paymentSecret: PAYMENT_SECRET });
  t.after(() => app.close());
  const train = await addTrain({ stations: ['A', 'B', 'C'], berths });
  const hold = async (holdSeconds = 300): Promise<Booking> => {
    const result = await book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'C', passengerName: 'Asha' }, randomUUID(), { holdSeconds });
    assert.ok(typeof result === 'object', JSON.stringify(result));
    return result;
  };
  /** Everything the database knows about a booking and its payments. */
  const saved = async (bookingId: string) => {
    const { rows: [booking] } = await pool.query<{ status: string; paymentId: string | null }>(
      'SELECT status, payment_id AS "paymentId" FROM bookings WHERE id = $1', [bookingId]);
    const { rows: payments } = await pool.query<{ id: string }>('SELECT id FROM payments WHERE booking_id = $1 ORDER BY id', [bookingId]);
    const { rows: events } = await pool.query<{ kind: string; paymentId: string | null }>(
      'SELECT kind, payment_id AS "paymentId" FROM outbox WHERE booking_id = $1 ORDER BY kind, payment_id', [bookingId]);
    return { status: booking?.status, usedPayment: booking?.paymentId ?? null, payments: payments.map(({ id }) => id), events };
  };
  return { app, pool, hold, saved, lines };
}

const paymentFor = ({ id, farePaise = 0 }: Booking): Payment => ({ paymentId: `pay_${randomUUID()}`, bookingId: id, amountPaise: farePaise });
const CONFIRMED = { kind: 'booking_confirmed', paymentId: null };
const CANCELLED = { kind: 'booking_cancelled', paymentId: null };
const refundOf = ({ paymentId }: Payment) => ({ kind: 'refund', paymentId });

test('a payment in time confirms the booking, and the passenger will hear of it', async (t) => {
  const { app, hold, saved } = await setUp(t);
  const booking = await hold();
  const payment = paymentFor(booking);
  const response = await sendPayment(app, payment);
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), { status: 'received' });
  assert.deepEqual(await saved(booking.id),
    { status: 'confirmed', usedPayment: payment.paymentId, payments: [payment.paymentId], events: [CONFIRMED] });
  const seen = (await app.inject({ method: 'GET', url: `/bookings/${booking.id}` })).json<Booking>();
  assert.equal(seen.status, 'confirmed');
  assert.equal(seen.holdExpiresAt, undefined);
});

test('I6: a payment after the deadline is refunded and never confirms, whether the hold was already ended or not', async (t) => {
  const { app, pool, hold, saved } = await setUp(t);
  for (const ended of [false, true]) {
    const booking = await hold(0);
    if (ended) await pool.query("UPDATE bookings SET status = 'expired' WHERE id = $1", [booking.id]);
    const payment = paymentFor(booking);
    assert.equal((await sendPayment(app, payment)).statusCode, 200);
    assert.deepEqual(await saved(booking.id),
      { status: ended ? 'expired' : 'held', usedPayment: null, payments: [payment.paymentId], events: [refundOf(payment)] });
    if (!ended) await pool.query("UPDATE bookings SET status = 'expired' WHERE id = $1", [booking.id]); // Frees the only berth.
  }
});

for (const [name, change] of [
  ['of a wrong amount', (payment: Payment) => ({ ...payment, amountPaise: payment.amountPaise - 1 })],
  ['of too much', (payment: Payment) => ({ ...payment, amountPaise: payment.amountPaise + 1 })],
  ['for a booking that does not exist', (payment: Payment) => ({ ...payment, bookingId: randomUUID() })],
] as const) {
  test(`I6: a payment ${name} is refunded, and the hold goes on`, async (t) => {
    const { app, hold, saved } = await setUp(t);
    const booking = await hold();
    const payment = change(paymentFor(booking));
    assert.equal((await sendPayment(app, payment)).statusCode, 200);
    assert.deepEqual((await saved(payment.bookingId ?? '')).events, [refundOf(payment)]);
    assert.equal((await saved(booking.id)).status, 'held');
    assert.equal((await sendPayment(app, paymentFor(booking))).statusCode, 200);
    assert.equal((await saved(booking.id)).status, 'confirmed');
  });
}

test('I6: a payment whose booking id nobody can read is refunded once, and somebody is told', async (t) => {
  const { app, pool, lines } = await setUp(t);
  for (const bookingId of [`urn:uuid:${randomUUID()}`, '42', '', "'; --", 'x'.repeat(300)]) {
    const payment = { paymentId: `pay_${randomUUID()}`, bookingId, amountPaise: 7 };
    for (const copy of ['first', 'second']) assert.equal((await sendPayment(app, payment)).statusCode, 200, `${copy} ${bookingId}`);
    const { rows } = await pool.query(`SELECT p.booking_id, p.amount_paise, o.kind, o.booking_id AS for_booking
      FROM payments p LEFT JOIN outbox o ON o.payment_id = p.id WHERE p.id = $1`, [payment.paymentId]);
    assert.deepEqual(rows, [{ booking_id: null, amount_paise: 7, kind: 'refund', for_booking: null }]);
    assert.match(lines.join(''), new RegExp(`"level":50.*"paymentId":"${payment.paymentId}"`));
  }
  assert.doesNotMatch(lines.join(''), /urn:uuid|xxx/);
});

test('a signed payment that we cannot even store leaves its number in the log, and nothing else of it', async (t) => {
  const { app, lines } = await setUp(t);
  const errors = () => lines.filter((line) => line.includes('"level":50')).join('');
  const paymentId = `pay_${randomUUID()}`;
  const send = (fields: object, change?: { type?: string; secret?: string }) =>
    sendPayment(app, { paymentId, bookingId: randomUUID(), amountPaise: 1, ...fields }, change);
  assert.equal((await send({ amountPaise: 'a lot' }, { type: 'payment.failed' })).statusCode, 400); // No money moved.
  assert.equal((await send({ amountPaise: 'a lot' }, { secret: 'somebody-elses-secret' })).statusCode, 401);
  assert.equal((await sendPayment(app, { paymentId, bookingId: '', amountPaise: 1 }, { headers: { 'content-type': 'text/plain' } })).statusCode, 415);
  assert.equal(errors(), ''); // Anybody could write into the log this way.
  for (const fields of [{ amountPaise: 2 ** 31 }, { amountPaise: 0.5 }, { bookingId: 42 }, { bookingId: undefined }, { note: 'SECRET' }]) {
    lines.length = 0;
    assert.equal((await send(fields)).statusCode, 400, JSON.stringify(fields));
    assert.match(errors(), new RegExp(`"paymentId":"${paymentId}"`), JSON.stringify(fields));
  }
  lines.length = 0;
  assert.equal((await send({ paymentId: 'not a number: SECRET' })).statusCode, 400); // A number like this could hold anything.
  assert.match(errors(), /cannot be used/);
  assert.doesNotMatch(errors(), /SECRET/);
});

test('a payment that cannot be stored in time is "busy" for the provider and an error in the log, and counts when it is sent again', { timeout: 15_000 }, async (t) => {
  const { app, hold, saved, lines } = await setUp(t);
  const booking = await hold();
  const payment = paymentFor(booking);
  const refused = await asOwner(async (slow) => {
    await slow.query('BEGIN');
    await slow.query('SELECT FROM bookings WHERE id = $1 FOR UPDATE', [booking.id]);
    const answer = await sendPayment(app, payment);
    await slow.query('ROLLBACK');
    return answer;
  });
  assert.deepEqual([refused.statusCode, refused.json<{ error: string }>().error], [503, 'busy']);
  const errors = lines.filter((line) => line.includes('"level":50'));
  assert.equal(errors.length, 1, errors.join(''));
  assert.match(errors.join(''), new RegExp(`"paymentId":"${payment.paymentId}".*could not be stored in time`));
  assert.ok(!lines.join('').includes(booking.id)); // Whoever knows it can cancel the booking (SEC-017).
  assert.deepEqual((await saved(booking.id)).payments, []);
  assert.equal((await sendPayment(app, payment)).statusCode, 200);
  assert.equal((await saved(booking.id)).status, 'confirmed');
});

test('I3: a second payment for the same booking is refunded', async (t) => {
  const { app, hold, saved } = await setUp(t);
  const booking = await hold();
  const [first, second] = [paymentFor(booking), paymentFor(booking)];
  await sendPayment(app, first);
  await sendPayment(app, second);
  const { usedPayment, events } = await saved(booking.id);
  assert.equal(usedPayment, first.paymentId);
  assert.deepEqual(events, [CONFIRMED, refundOf(second)]);
});

test('cancelling a paid booking refunds it once, and a payment for a cancelled booking is refunded too', async (t) => {
  const { app, pool, hold, saved } = await setUp(t);
  const paid = await hold();
  const payment = paymentFor(paid);
  await sendPayment(app, payment);
  await Promise.all([cancelBooking(pool, paid.id), cancelBooking(pool, paid.id), cancelBooking(pool, paid.id)]);
  await sendPayment(app, payment); // A late copy.
  assert.deepEqual(await saved(paid.id),
    { status: 'cancelled', usedPayment: payment.paymentId, payments: [payment.paymentId], events: [CANCELLED, CONFIRMED, refundOf(payment)] });

  const unpaid = await hold();
  await cancelBooking(pool, unpaid.id);
  assert.deepEqual((await saved(unpaid.id)).events, []); // Nothing was paid, so there is nothing to pay back.
  const late = paymentFor(unpaid);
  await sendPayment(app, late);
  assert.deepEqual((await saved(unpaid.id)).events, [refundOf(late)]);
});

test('messages in the wrong order: a failed attempt changes nothing, before or after the one that succeeds', async (t) => {
  const { app, hold, saved } = await setUp(t);
  const booking = await hold();
  const failed = paymentFor(booking);
  assert.equal((await sendPayment(app, failed, { type: 'payment.failed' })).statusCode, 200);
  assert.equal((await saved(booking.id)).status, 'held');
  const paid = paymentFor(booking);
  await sendPayment(app, paid);
  assert.equal((await sendPayment(app, failed, { type: 'payment.failed' })).statusCode, 200);
  assert.deepEqual(await saved(booking.id),
    { status: 'confirmed', usedPayment: paid.paymentId, payments: [paid.paymentId], events: [CONFIRMED] });
});

test('one payment number for two different payments: the first one counts, and the second changes nothing', async (t) => {
  const { app, hold, saved } = await setUp(t, 2);
  const [first, second] = [await hold(), await hold()];
  const payment = paymentFor(first);
  await sendPayment(app, payment);
  assert.equal((await sendPayment(app, { ...payment, bookingId: second.id })).statusCode, 200);
  assert.equal((await saved(first.id)).status, 'confirmed');
  assert.deepEqual(await saved(second.id), { status: 'held', usedPayment: null, payments: [], events: [] });
});

/** Runs the change in an open transaction, starts requests, and ends it once all of them wait for it, or for each other. */
async function whileWaiting<T>(
  change: (rival: Client) => Promise<unknown>, start: () => Promise<T>[], end: 'COMMIT' | 'ROLLBACK', until = 0,
): Promise<T[]> {
  return asOwner((watcher) => asOwner(async (rival) => {
    const { rows: [{ pid } = {}] } = await rival.query<{ pid?: number }>('SELECT pg_backend_pid() AS pid');
    await rival.query('BEGIN');
    await change(rival);
    const answers = start();
    const giveUp = Date.now() + 1500; // Less than the 2 seconds after which PostgreSQL gives up on them.
    for (let waiting = 0; waiting < answers.length; await sleep(5)) {
      assert.ok(Date.now() < giveUp, `${waiting} of ${answers.length} requests are waiting`);
      const { rowCount } = await watcher.query(`
        WITH RECURSIVE behind AS (
          SELECT $1::integer AS pid
          UNION SELECT a.pid FROM behind b JOIN pg_stat_activity a ON b.pid = ANY (pg_blocking_pids(a.pid))
        ) SELECT FROM behind WHERE pid <> $1`, [pid]);
      waiting = rowCount ?? 0;
    }
    await sleep(until - Date.now());
    await rival.query(end);
    return Promise.all(answers);
  }));
}

test('I3: ten copies of one message at the same moment confirm once, and all get 200', async (t) => {
  const { app, hold, saved } = await setUp(t);
  const booking = await hold();
  const payment = paymentFor(booking);
  const answers = await whileWaiting((rival) => rival.query('SELECT FROM bookings WHERE id = $1 FOR UPDATE', [booking.id]),
    () => Array.from({ length: 10 }, () => sendPayment(app, payment)), 'COMMIT');
  assert.deepEqual(answers.map(({ statusCode }) => statusCode), Array(10).fill(200));
  assert.deepEqual(await saved(booking.id),
    { status: 'confirmed', usedPayment: payment.paymentId, payments: [payment.paymentId], events: [CONFIRMED] });
});

test('I3: five payments for one booking at the same moment: one confirms it, and four are refunded', async (t) => {
  const { app, hold, saved } = await setUp(t);
  const booking = await hold();
  const payments = Array.from({ length: 5 }, () => paymentFor(booking));
  await whileWaiting((rival) => rival.query('SELECT FROM bookings WHERE id = $1 FOR UPDATE', [booking.id]),
    () => payments.map((payment) => sendPayment(app, payment)), 'COMMIT');
  const { status, usedPayment, events } = await saved(booking.id);
  assert.equal(status, 'confirmed');
  const others = payments.filter(({ paymentId }) => paymentId !== usedPayment);
  assert.equal(others.length, 4);
  assert.deepEqual(events, [CONFIRMED, ...others.map(refundOf).sort((a, b) => (a.paymentId < b.paymentId ? -1 : 1))]);
});

for (const end of ['COMMIT', 'ROLLBACK'] as const) {
  test(`I6: a payment that waits for a cancellation is ${end === 'COMMIT' ? 'refunded' : 'used'} after its ${end}`, async (t) => {
    const { app, hold, saved } = await setUp(t);
    const booking = await hold();
    const payment = paymentFor(booking);
    await whileWaiting(
      (rival) => rival.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [booking.id]),
      () => [sendPayment(app, payment)], end);
    const { status, events } = await saved(booking.id);
    assert.deepEqual({ status, events }, end === 'COMMIT'
      ? { status: 'cancelled', events: [refundOf(payment)] } : { status: 'confirmed', events: [CONFIRMED] });
  });
}

for (const [name, change, end] of [
  ['only looked at', 'SELECT FROM bookings WHERE id = $1 FOR UPDATE', 'COMMIT'],
  ['almost cancelled', "UPDATE bookings SET status = 'cancelled' WHERE id = $1", 'ROLLBACK'],
] as const) {
  test(`I6: a payment that came in time, but got its turn after the deadline, is refunded and not lost (a hold that somebody ${name})`, async (t) => {
    const { app, hold, saved } = await setUp(t);
    const booking = await hold(1);
    const payment = paymentFor(booking);
    const [answer] = await whileWaiting((rival) => rival.query(change, [booking.id]),
      () => [sendPayment(app, payment)], end, Date.parse(booking.holdExpiresAt ?? '') + 50);
    assert.equal(answer?.statusCode, 200, answer?.body);
    assert.deepEqual(await saved(booking.id),
      { status: 'held', usedPayment: null, payments: [payment.paymentId], events: [refundOf(payment)] });
  });
}

test('a cancellation that gets its turn after the deadline changes nothing, and says that the hold is still to be ended', async (t) => {
  const { app, hold, saved } = await setUp(t);
  const booking = await hold(1);
  const [answer] = await whileWaiting((rival) => rival.query('SELECT FROM bookings WHERE id = $1 FOR UPDATE', [booking.id]),
    () => [app.inject({ method: 'POST', url: `/bookings/${booking.id}/cancel` })], 'COMMIT', Date.parse(booking.holdExpiresAt ?? '') + 50);
  assert.equal(answer?.statusCode, 200, answer?.body);
  assert.equal(answer.json<Booking>().status, 'held');
  assert.equal((await saved(booking.id)).status, 'held'); // Still to be ended by the worker.
});

test('I2, I6: around the deadline a hold either becomes a booking, or expires and the payment is refunded', { timeout: 60_000 }, async (t) => {
  const ROUNDS = 60;
  const { app, pool, hold, saved } = await setUp(t, ROUNDS);
  const outcomes = { confirmed: 0, expired: 0 };
  await Promise.all(Array.from({ length: 6 }, async (_, lane) => {
    for (let round = lane; round < ROUNDS; round += 6) {
      const booking = await hold(0.15);
      const payment = paymentFor(booking);
      const paying = sleep(Math.random() * 300).then(() => sendPayment(app, payment));
      let ended = false; // Tries to end the hold again and again, as the worker will.
      for (const giveUp = Date.now() + 2000; !ended && Date.now() < giveUp;) {
        const { rows: [now] } = await pool.query<{ status: string }>(`WITH ended AS (
          UPDATE bookings SET status = 'expired' WHERE id = $1 AND status = 'held' AND now() >= hold_expires_at RETURNING status
        ) SELECT coalesce((SELECT status FROM ended), status) AS status FROM bookings WHERE id = $1`, [booking.id]);
        ended = now?.status !== 'held';
      }
      assert.equal((await paying).statusCode, 200);
      const { status, events } = await saved(booking.id);
      assert.ok(status === 'confirmed' || status === 'expired', status);
      assert.deepEqual(events, status === 'confirmed' ? [CONFIRMED] : [refundOf(payment)]);
      outcomes[status] += 1;
    }
  }));
  t.diagnostic(JSON.stringify(outcomes));
  assert.ok(outcomes.confirmed > 5 && outcomes.expired > 5, JSON.stringify(outcomes)); // Otherwise the deadline was never close.
});

test('the database refuses a booking with the payment of another one, with too little money, and without a payment', async (t) => {
  const { app, pool, hold } = await setUp(t, 2);
  const [first, second] = [await hold(), await hold()];
  const payment = paymentFor(first);
  await sendPayment(app, payment);
  const confirm = (paymentId: string | null) => pool.query("UPDATE bookings SET status = 'confirmed', payment_id = $2 WHERE id = $1", [second.id, paymentId]);
  await assert.rejects(confirm(payment.paymentId), /paid_for_this_booking/);
  await pool.query("INSERT INTO payments (id, booking_id, amount_paise) VALUES ($1, $2, 1)", [`${payment.paymentId}_low`, second.id]);
  await assert.rejects(confirm(`${payment.paymentId}_low`), /paid_for_this_booking/); // The wrong amount.
  await assert.rejects(confirm(null), /only a payment confirms/);
  for (const other of [null, 'another']) {
    await assert.rejects(pool.query('UPDATE bookings SET payment_id = $2 WHERE id = $1', [first.id, other]), /payment of a booking cannot be changed/);
  }
});

test('the database refuses a message about no booking', async (t) => {
  const { pool } = await setUp(t);
  await assert.rejects(pool.query("INSERT INTO outbox (kind) VALUES ('booking_confirmed')"), /check constraint/);
});

test('the database writes down at most one refund for each payment', async (t) => {
  const { app, pool, hold } = await setUp(t);
  const booking = await hold(0);
  const payment = paymentFor(booking);
  await sendPayment(app, payment);
  const again = 'INSERT INTO outbox (kind, booking_id, payment_id) VALUES ($1, $2, $3)';
  await assert.rejects(pool.query(again, ['refund', booking.id, payment.paymentId]), /one_refund_per_payment/);
  await assert.rejects(pool.query(again, ['refund', booking.id, null]), /check constraint/);
});

test('a message that the provider did not sign is refused before it is read, and changes nothing', async (t) => {
  const { app, hold, saved } = await setUp(t);
  const booking = await hold();
  const payment = paymentFor(booking);
  const refuse = (name: string, answer: Awaited<ReturnType<typeof send>>) => {
    assert.equal(answer.statusCode, 401, `${name}: ${answer.body}`);
    assert.deepEqual(answer.json(), { error: 'wrong_signature', message: 'The signature is missing, wrong or too old.' });
  };
  const send = (change: Parameters<typeof sendPayment>[2]) => sendPayment(app, payment, change);
  const body = JSON.stringify({ type: 'payment.succeeded', ...payment });
  const good = signMessage('payment', PAYMENT_SECRET, body);
  const signedAs = (signature: unknown) => send({ headers: { 'payment-signature': signature } });

  refuse('another secret', await send({ secret: 'somebody-elses-secret' }));
  refuse('other bytes', await send({ payload: body.replace('succeeded', 'succeeded ') }));
  refuse('not even JSON', await send({ payload: '{' }));
  refuse('six minutes old', await send({ seconds: NOW() - 360 }));
  refuse('six minutes ahead', await send({ seconds: NOW() + 360 }));
  refuse('a job that our own worker signed, even with the same secret', await signedAs(signMessage('job', PAYMENT_SECRET, body)));
  refuse('a newer time than the signed one', await signedAs(signMessage('payment', PAYMENT_SECRET, body, NOW() - 360).replace(/t=\d+/, `t=${NOW()}`)));
  refuse('the header twice', await signedAs([good, good]));
  for (const broken of ['', 'x', good.toUpperCase(), good.slice(0, -1), `${good}0`, ` , ${good}`, good.replace('v1=', 'v0=')]) {
    refuse(`"${broken}"`, await signedAs(broken));
  }
  refuse('no header', await app.inject({ method: 'POST', url: '/payments/messages', headers: { 'content-type': 'application/json' }, payload: body }));
  refuse('no body', await app.inject({ method: 'POST', url: '/payments/messages', headers: { 'payment-signature': good } }));
  assert.deepEqual(await saved(booking.id), { status: 'held', usedPayment: null, payments: [], events: [] });
  assert.equal((await signedAs(good)).statusCode, 200); // Four minutes would be fine as well:
  assert.equal((await send({ seconds: NOW() - 240 })).statusCode, 200);
});

test('a signed message that makes no sense is a 400, and other kinds of content are refused', async (t) => {
  const { app } = await setUp(t);
  const sendSigned = (app_: FastifyInstance, payload: string, type = 'application/json') => app_.inject({
    method: 'POST', url: '/payments/messages', payload, headers: { 'content-type': type, 'payment-signature': signMessage('payment', PAYMENT_SECRET, payload) },
  });
  const good = { type: 'payment.succeeded', paymentId: 'pay_1', bookingId: randomUUID(), amountPaise: 1 };
  for (const change of [
    { type: 'payment.maybe' }, { paymentId: '' }, { paymentId: 'x'.repeat(65) }, { paymentId: 'a b' }, { paymentId: 81 }, { bookingId: 81 },
    { amountPaise: 0 }, { amountPaise: -1 }, { amountPaise: 1.5 }, { amountPaise: '1' }, { amountPaise: 2 ** 31 }, { amountPaise: undefined }, { note: 'x' },
  ]) {
    const response = await sendSigned(app, JSON.stringify({ ...good, ...change }));
    assert.equal(response.statusCode, 400, JSON.stringify(change));
  }
  for (const payload of ['{', 'null', '[]', '{"__proto__":{}}']) assert.equal((await sendSigned(app, payload)).statusCode, 400, payload);
  assert.equal((await sendSigned(app, 'type=payment.succeeded', 'application/x-www-form-urlencoded')).statusCode, 415);
  assert.equal((await sendSigned(app, JSON.stringify(good), 'text/plain')).statusCode, 415);
});
