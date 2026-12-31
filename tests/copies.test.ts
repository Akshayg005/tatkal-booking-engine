// Copies of one request that are here at the same moment book once, together (0023). The database is not needed for that, so this tries it without one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Booking, BookingRefusal, NewBooking } from '../src/bookings.ts';
import { Working } from '../src/copies.ts';
import { Busy } from '../src/db.ts';

const WANTED: NewBooking = { train: '12951', date: '2030-06-15', class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' };
const BOOKING = { id: 'one' } as Booking;

/** A server on which every try to book hangs until the test ends it. */
function open() {
  const working = new Working();
  const tries: PromiseWithResolvers<Booking | BookingRefusal>[] = [];
  const book = () => {
    const attempt = Promise.withResolvers<Booking | BookingRefusal>();
    tries.push(attempt);
    return attempt.promise;
  };
  const come = (change: Partial<NewBooking> = {}, key = 'K1') => working.on(key, (copies) => copies.book({ ...WANTED, ...change }, book));
  return { working, tries, come };
}

test('I3: copies at the same moment book once, and all get that booking', async () => {
  const { tries, come } = open();
  const all = [come(), come(), come()];
  const other = come({}, 'K2');
  assert.equal(tries.length, 2, 'one for each key');
  tries[0]?.resolve(BOOKING);
  assert.deepEqual(await Promise.all(all), [BOOKING, BOOKING, BOOKING]);
  tries[1]?.resolve('sold_out');
  assert.equal(await other, 'sold_out', 'another buyer has nothing to do with it');
});

test('I3: "sold out" is said only if no other copy can still get a berth', async () => {
  const { working, tries, come } = open();
  const alone = [come(), come()];
  tries[0]?.resolve('sold_out');
  assert.deepEqual(await Promise.all(alone), ['sold_out', 'sold_out']);

  const door = Promise.withResolvers<undefined>();
  const atTheDoor = working.on('K1', async (copies) => {
    await door.promise;
    return copies.book(WANTED, () => Promise.resolve(BOOKING)); // Somebody has cancelled meanwhile.
  });
  const inside = come();
  tries[1]?.resolve('sold_out');
  assert.equal(await inside, 'just_sold');
  door.resolve(undefined);
  assert.equal(await atTheDoor, BOOKING, 'it must look again, and not get the old answer');
});

test('the same key for something else never gets the booking, and never "sold out"', async () => {
  for (const change of [{ train: '12952' }, { date: '2030-06-16' }, { class: '3A' }, { from: 'C' }, { to: 'C' }, { passengerName: 'Ravi' }]) {
    const { tries, come } = open();
    const [first, other] = [come(), come(change)];
    assert.equal(tries.length, 1);
    tries[0]?.resolve(BOOKING);
    assert.deepEqual([await first, await other], [BOOKING, 'key_reused']);

    const [again, another] = [come(), come(change)];
    tries[1]?.resolve('sold_out');
    assert.equal(await again, 'sold_out');
    await assert.rejects(another, Busy);
  }
});

test('a copy that wants to wait for a berth shares the booking, but not the refusal of one that does not', async () => {
  const { tries, come } = open();
  const both = [come(), come({ waitlist: true })];
  tries[0]?.resolve(BOOKING);
  assert.deepEqual(await Promise.all(both), [BOOKING, BOOKING]);
  const [first, patient] = [come(), come({ waitlist: true })];
  tries[1]?.resolve('sold_out');
  assert.equal(await first, 'sold_out');
  await assert.rejects(patient, Busy);
});

test('when the shared try fails, every copy hears it, and the next one starts anew', async () => {
  const { tries, come } = open();
  const all = [come(), come()];
  tries[0]?.reject(new Error('the database has gone quiet'));
  for (const answer of all) await assert.rejects(answer, /gone quiet/);
  const next = come();
  tries[1]?.resolve(BOOKING);
  assert.equal(await next, BOOKING);
});
