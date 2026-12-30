// Would the load tool notice a violation? Each one is planted once (0021).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Client } from 'pg';
import { compareWithTold, type Told } from '../bench/check.ts';
import { migrate } from '../src/migrate.ts';
import { PASSWORDS, withDatabase } from './helpers.ts';
import { addTrain, asOwner } from './trains.ts';

const DATABASE = 'booking_test_rush';
const drop = () => asOwner((owner) => owner.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`), 'postgres');
let train = '';

before(async () => {
  await drop();
  await asOwner((owner) => owner.query(`CREATE DATABASE ${DATABASE}`), 'postgres');
  await migrate(withDatabase(DATABASE), PASSWORDS);
  await asOwner((owner) => owner.query('CREATE SEQUENCE test_trains'), DATABASE);
  train = await addTrain({ stations: ['A', 'B'], berths: 5 }, DATABASE);
});
after(drop);

/** Somebody with a hold that was made two seconds ago, and what they would have to be told. Nothing is kept. */
const withBooking = (work: (owner: Client, told: Told) => Promise<void>) => asOwner(async (owner) => {
  await owner.query('BEGIN');
  const key = randomUUID();
  const { rows: [booking] } = await owner.query<{ id: string; at: Date }>(`
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
    SELECT $1, r.id, b.id, 0, 1, 'Asha', $2, 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number)
    WHERE train_number = $1 AND b.number = 1 RETURNING id, booked_at AS at`, [train, key]);
  assert.ok(booking);
  await work(owner, { key, ended: 'held', booking: booking.id, askedAt: booking.at.getTime() + 2_000 });
  await owner.query('ROLLBACK');
}, DATABASE);

test('people who were told the truth are no violation', () => withBooking(async (owner, told) => {
  const soldOut: Told = { key: randomUUID(), ended: 'sold out', askedAt: told.askedAt };
  assert.deepEqual(await compareWithTold(owner, [told, soldOut]), { violations: [], berthsNobodyKnowsOf: 0, bookedMeanwhile: 0 });
}));

test('somebody in line has a booking too, and it is noticed if that is not there', () => withBooking(async (owner, told) => {
  assert.deepEqual((await compareWithTold(owner, [{ ...told, ended: 'waiting' }])).violations, []);
  assert.deepEqual((await compareWithTold(owner, [{ ...told, ended: 'waiting', booking: randomUUID() }])).violations, ['I3: somebody was told of a booking that is not there, or not theirs: 1']);
}));

for (const ended of ['sold out', 'refused'] as const) {
  test(`I3: it notices somebody who heard "${ended}" although a request of theirs had made a booking`, () => withBooking(async (owner, { key, askedAt }) => {
    const { violations } = await compareWithTold(owner, [{ key, ended, askedAt }]);
    assert.deepEqual(violations, ['I3: somebody heard "sold out" or a refusal, but a request of theirs had made a booking: 1']);
    // Their last request was on its way before the booking was made, by a copy whose connection was cut. The server could not know.
    assert.deepEqual(await compareWithTold(owner, [{ key, ended, askedAt: askedAt - 2_001 }]), { violations: [], berthsNobodyKnowsOf: 0, bookedMeanwhile: 1 });
  }));
}

test('a berth that is taken for somebody who never got an answer is counted, but is no violation', () => withBooking(async (owner, { key, askedAt }) => {
  assert.deepEqual(await compareWithTold(owner, [{ key, ended: 'no final answer', askedAt }]), { violations: [], berthsNobodyKnowsOf: 1, bookedMeanwhile: 0 });
}));

test('I3: it notices a booking of somebody else, one that is not there, and one that nobody asked for', () => withBooking(async (owner, told) => {
  const ask = async (people: Told[]) => (await compareWithTold(owner, people)).violations;
  assert.deepEqual(await ask([told, { ...told, key: randomUUID() }]), ['I3: somebody was told of a booking that is not there, or not theirs: 1']);
  assert.deepEqual(await ask([{ ...told, booking: randomUUID() }]), ['I3: somebody was told of a booking that is not there, or not theirs: 1']);
  assert.deepEqual(await ask([]), ['I3: a booking that nobody asked for: 1']);
}));

test('I6: it notices a payment that is neither used nor refunded', () => withBooking(async (owner, told) => {
  await owner.query("INSERT INTO payments (id, booking_id, amount_paise) VALUES ('lost', $1, 1)", [told.booking]);
  assert.deepEqual((await compareWithTold(owner, [told])).violations, ['I6: a payment is neither used nor refunded, or both: 1']);
}));
