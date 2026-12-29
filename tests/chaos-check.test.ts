// The chaos run is only worth something if its check notices what went wrong. So this breaks a correct story in one way at a time.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { RULE_NAMES, findProblems, type Seen } from '../chaos/check.ts';
import { book, cancelBooking, type Booking } from '../src/bookings.ts';
import { createPool } from '../src/db.ts';
import { recordPayment } from '../src/payments.ts';
import { appDatabase } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const DATABASE = 'booking_test_chaos'; // Its own, because the check looks at everything in it.

/**
 * One berth, in this order: "sold" is paid, twice, and then cancelled, so "first" gets the berth from the line and pays for it. "second" still waits.
 * Everything has been sent.
 */
async function tellStory() {
  const pool = createPool(appDatabase(DATABASE));
  try {
    const train = await addTrain({ stations: ['A', 'B', 'C'], berths: 1 }, DATABASE);
    const ask = async (): Promise<Booking> => {
      const booking = await book(pool, { train, date: DATE, class: 'SL', from: 'A', to: 'C', passengerName: 'Asha', waitlist: true }, randomUUID());
      assert.ok(typeof booking === 'object', JSON.stringify(booking));
      return booking;
    };
    const [sold, first, second] = [await ask(), await ask(), await ask()];
    const payments: Seen['payments'] = [];
    const pay = async ({ id }: Booking) => {
      const payment = { paymentId: randomUUID(), bookingId: id, amountPaise: 30_000 };
      payments.push(payment);
      await recordPayment(pool, payment);
    };
    await pay(sold);
    await pay(sold);
    await cancelBooking(pool, sold.id);
    await pay(first);
    return { sold, first, second, payments };
  } finally {
    await pool.end();
  }
}

test('the check of the chaos run finds every kind of problem, and none in a correct story', async (t) => {
  await asOwner((owner) => owner.query('TRUNCATE bookings, payments, outbox'), DATABASE);
  const { sold, first, second, payments } = await tellStory();
  await asOwner(async (owner) => {
    await owner.query('UPDATE outbox SET done_at = now()');
    const { rows: jobs } = await owner.query<{ eventId: string; kind: string; bookingId: string; paymentId: string }>(
      'SELECT id AS "eventId", kind, booking_id AS "bookingId", payment_id AS "paymentId" FROM outbox ORDER BY id');
    const seen: Seen = {
      buyers: [sold.id, first.id, second.id], payments,
      refunds: jobs.filter(({ kind }) => kind === 'refund').map(({ eventId, paymentId }) => ({ eventId, paymentId, amountPaise: 30_000 })),
      messages: jobs.filter(({ kind }) => kind !== 'refund').map(({ eventId, bookingId, kind }) => ({ eventId, bookingId, kind })),
    };
    assert.deepEqual([seen.refunds.length, seen.messages.map(({ kind }) => kind).sort()],
      [2, ['berth_offered', 'booking_cancelled', 'booking_confirmed', 'booking_confirmed']]);
    assert.deepEqual(await findProblems(owner, seen), new Map());

    const [used, refund, message] = [payments[2], seen.refunds[0], seen.messages[0]];
    assert.ok(used && refund && message);
    const noticed = new Set<string>();
    /** Breaks the story, asks for the rules that the check calls broken, and undoes everything. */
    const breaks = (name: string, expected: string[], change: { sql?: string; seen?: Partial<Seen> }) => t.test(name, async () => {
      await owner.query('BEGIN');
      try {
        // Our own rules would refuse most of this, so they are off in this one transaction.
        await owner.query('SET LOCAL session_replication_role = replica');
        await owner.query('ALTER TABLE bookings DROP CONSTRAINT no_berth_sold_twice');
        if (change.sql) assert.ok((await owner.query(change.sql)).rowCount, 'nothing was broken');
        const found = [...(await findProblems(owner, { ...seen, ...change.seen })).keys()];
        assert.deepEqual(found.sort(), expected.sort());
        for (const rule of found) noticed.add(rule);
      } finally {
        await owner.query('ROLLBACK');
      }
    });

    await breaks('two people on one berth', ['I1: a berth is sold twice'], {
      sql: `UPDATE bookings SET status = 'held', berth_id = (SELECT berth_id FROM bookings WHERE id = '${first.id}'), waitlist_number = NULL, hold_expires_at = now() + interval '1 minute' WHERE id = '${second.id}'`,
    });
    await breaks('two people on parts of one berth that overlap', ['I1: a berth is sold twice'], {
      sql: `UPDATE bookings SET status = 'held', berth_id = (SELECT berth_id FROM bookings WHERE id = '${first.id}'), waitlist_number = NULL, hold_expires_at = now() + interval '1 minute', from_stop = 1 WHERE id = '${second.id}'`,
    });
    await breaks('a hold that nobody ended', ['I2: a hold is still open after its deadline', 'I6: a payment is neither used nor refunded'], {
      sql: `UPDATE bookings SET status = 'held', hold_expires_at = now() - interval '1 second' WHERE id = '${first.id}'`,
    });
    await breaks('a second booking for one request', ['I3: a buyer has no booking, or a booking has no buyer'], { seen: { buyers: [sold.id, first.id] } });
    await breaks('a lost booking', ['I3: a buyer has no booking, or a booking has no buyer'], { sql: `DELETE FROM bookings WHERE id = '${second.id}'` });
    await breaks('a free berth and somebody who waits', ['I4: somebody waits while a berth is free for their journey', 'I6: a payment is neither used nor refunded'], {
      sql: `UPDATE bookings SET status = 'expired' WHERE id = '${first.id}'`,
    });
    await breaks('a berth for the second in line', ['I4: somebody was passed over'], {
      sql: `UPDATE bookings SET waitlist_number = -waitlist_number, hold_expires_at = CASE id WHEN '${first.id}' THEN hold_expires_at - interval '3 seconds' END WHERE waitlist_number IS NOT NULL`,
    });
    await breaks('a payment that we never stored', ['I6: a payment never reached us, or with another amount'], {
      seen: { payments: [...payments, { paymentId: 'lost', bookingId: sold.id, amountPaise: 30_000 }] },
    });
    await breaks('a payment stored with another amount', ['I6: a payment never reached us, or with another amount'], { sql: `UPDATE payments SET amount_paise = 1 WHERE id = '${used.paymentId}'` });
    await breaks('a payment without a refund', ['I6: a payment is neither used nor refunded', 'a passenger got a message about something that did not happen'], {
      sql: `DELETE FROM outbox WHERE id = '${refund.eventId}'`,
      seen: { refunds: seen.refunds.slice(1), messages: [...seen.messages, { eventId: refund.eventId, bookingId: second.id, kind: 'booking_confirmed' }] },
    });
    await breaks('a refund written down for a payment in use', ['I6: a payment is both used and refunded', 'a job counts as done, but nobody has received it'], {
      sql: `INSERT INTO outbox (kind, booking_id, payment_id, done_at) VALUES ('refund', '${first.id}', '${used.paymentId}', now())`,
    });
    await breaks('a refund paid for a payment in use', ['I6: a payment is both used and refunded'], {
      seen: { refunds: [...seen.refunds, { eventId: randomUUID(), paymentId: used.paymentId, amountPaise: 30_000 }] },
    });
    await breaks('the same refund as two events', ['I6: a payment was refunded twice'], { seen: { refunds: [...seen.refunds, { ...refund, eventId: randomUUID() }] } });
    await breaks('a refund for a payment that nobody made', ['I6: a refund for nothing, or of a wrong amount'], {
      seen: { refunds: [...seen.refunds, { eventId: randomUUID(), paymentId: 'unknown', amountPaise: 30_000 }] },
    });
    await breaks('a refund of a wrong amount', ['I6: a refund for nothing, or of a wrong amount'], { seen: { refunds: [{ ...refund, amountPaise: 1 }, ...seen.refunds.slice(1)] } });
    await breaks('a job that nobody did', ['a job is not done'], { sql: `UPDATE outbox SET done_at = NULL WHERE id = '${message.eventId}'` });
    await breaks('a lost message', ['a job counts as done, but nobody has received it'], { seen: { messages: seen.messages.slice(1) } });
    await breaks('a lost refund', ['a job counts as done, but nobody has received it'], { seen: { refunds: seen.refunds.slice(1) } });
    await breaks('a message that was never written down', ['a message to a passenger was never written down'], { sql: `DELETE FROM outbox WHERE id = '${message.eventId}'` });
    await breaks('the same message as two events', ['a passenger got a message twice'], { seen: { messages: [...seen.messages, { ...message, eventId: randomUUID() }] } });
    await breaks('a message to somebody who still waits', ['a passenger got a message about something that did not happen'], {
      seen: { messages: [...seen.messages, { eventId: randomUUID(), bookingId: second.id, kind: 'berth_offered' }] },
    });
    assert.deepEqual([...noticed].sort(), [...RULE_NAMES].sort(), 'a rule was never seen to fail');
  }, DATABASE);
});
