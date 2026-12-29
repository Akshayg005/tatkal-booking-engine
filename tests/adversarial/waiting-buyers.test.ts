// Claims: an answer is true even if the buyer had to wait for another sale (I1, 0009), and two cancellations at the
// same moment both succeed (migration 0002). Each test holds the other side open, so the order is always the same.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Client } from 'pg';
import type { Booking } from '../../src/bookings.ts';
import { DATABASE_URL, appForTest, patientPools, withNewKey } from '../helpers.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';

/** A train from A to D with one berth, and short ways to use it. */
async function setUp(t: TestContext) {
  const app = appForTest(t, DATABASE_URL, patientPools());
  const train = await addTrain({ stations: ['A', 'B', 'C', 'D'], berths: 1 });
  const buy = (journey: string, passengerName = 'Asha') => app.inject({
    method: 'POST', url: '/bookings', headers: withNewKey(),
    payload: { train, date: DATE, class: 'SL', from: journey[0], to: journey[1], passengerName },
  });
  const cancel = (id: string) => app.inject({ method: 'POST', url: `/bookings/${id}/cancel` });
  const sellAll = (rival: Client) => rival.query(`
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
    SELECT $1, r.id, b.id, 0, 3, 'Ravi', gen_random_uuid(), 'held', now() + interval '5 minutes' FROM runs r JOIN berths b USING (train_number) WHERE train_number = $1`, [train]);
  const saved = async () => (await asOwner((owner) => owner.query<{ id: string; name: string; from: number; to: number }>(`
    SELECT id, passenger_name AS name, from_stop AS "from", to_stop AS "to"
    FROM bookings WHERE train_number = $1 AND cancelled_at IS NULL`, [train]))).rows;
  return { app, train, buy, cancel, sellAll, saved };
}

/** Opens a transaction, starts requests that must wait for it, and returns once all of them are waiting. */
async function makeWait<T>(rival: Client, change: () => Promise<unknown>, start: () => Promise<T>[]) {
  const { rows } = await rival.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  await rival.query('BEGIN');
  await change();
  const answers = start();
  await asOwner(async (watcher) => {
    const deadline = Date.now() + 1500; // Less than the 2 seconds after which PostgreSQL gives up on them.
    for (;;) {
      const waiting = await watcher.query<{ pid: number }>(
        'SELECT pid FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [rows[0]?.pid]);
      if (waiting.rows.length === answers.length) return;
      assert.ok(Date.now() < deadline, `${waiting.rows.length} of ${answers.length} requests are waiting`);
      await sleep(5);
    }
  });
  return { answers: Promise.all(answers) };
}

test('I1: when a sale is undone, the buyers who waited for it share the berth, and every answer is true', async (t) => {
  const { buy, sellAll, saved } = await setUp(t);
  const journeys = ['AB', 'BC', 'CD', 'AC', 'BD', 'AD', 'AB', 'CD'];
  const answers = await asOwner(async (rival) => {
    const waiting = await makeWait(rival, () => sellAll(rival), () => journeys.map((journey) => buy(journey)));
    await rival.query('ROLLBACK');
    return waiting.answers;
  });
  const sold = await saved();
  const overlaps = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from < b.to && b.from < a.to;
  assert.ok(sold.length > 0, 'the berth is free, but nobody got it');
  for (const a of sold) for (const b of sold) assert.ok(a.id === b.id || !overlaps(a, b), 'a berth was sold twice');

  const booked = answers.filter(({ statusCode }) => statusCode === 201).map((answer) => answer.json<Booking>().id);
  assert.deepEqual(booked.sort(), sold.map(({ id }) => id).sort());
  answers.forEach((answer, i) => {
    if (answer.statusCode === 201) return;
    assert.match(answer.json<{ error: string }>().error, /^(sold_out|just_sold)$/, answer.body);
    const wanted = { from: 'ABCD'.indexOf(journeys[i]?.[0] ?? ''), to: 'ABCD'.indexOf(journeys[i]?.[1] ?? '') };
    assert.ok(sold.some((other) => overlaps(other, wanted)), `${journeys[i]} was refused, but nobody bought any part of it`);
  });
});

test('a buyer who waited for a sale that was cancelled at once gets the berth', async (t) => {
  const { train, buy, sellAll } = await setUp(t);
  const [answer] = await asOwner(async (rival) => {
    const waiting = await makeWait(rival, () => sellAll(rival), () => [buy('BC')]);
    await rival.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE train_number = $1", [train]);
    await rival.query('COMMIT');
    return waiting.answers;
  });
  assert.equal(answer?.statusCode, 201, answer?.body);
});

for (const end of ['COMMIT', 'ROLLBACK']) {
  test(`cancellations that wait for another one succeed after its ${end}, and agree on the time`, async (t) => {
    const { buy, cancel } = await setUp(t);
    const { id } = (await buy('AD')).json<Booking>();
    const cancelledAt = async () => (await asOwner((owner) => owner.query<{ at: string | null }>(
      'SELECT cancelled_at::text AS at FROM bookings WHERE id = $1', [id]))).rows[0]?.at;

    const { answers, first } = await asOwner(async (rival) => {
      const waiting = await makeWait(rival,
        () => rival.query("UPDATE bookings SET status = 'cancelled', cancelled_at = '2030-01-01T00:00:00Z' WHERE id = $1", [id]),
        () => [cancel(id)]);
      const { rows } = await rival.query<{ at: string }>('SELECT cancelled_at::text AS at FROM bookings WHERE id = $1', [id]);
      const second = cancel(id);
      await rival.query(end);
      return { answers: [...await waiting.answers, await second], first: rows[0]?.at };
    });
    for (const answer of answers) {
      assert.equal(answer.statusCode, 200, answer.body);
      assert.equal(answer.json<Booking>().status, 'cancelled');
    }
    const at = await cancelledAt();
    assert.ok(at);
    if (end === 'COMMIT') assert.equal(at, first);
    else assert.notEqual(at, first);
  });
}
