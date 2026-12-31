// Claims: no berth is sold twice (I1), a buyer who loses a race never gets a failure of ours (0009), and nobody hears
// "sold out" while a berth is free (0014).
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import type { Booking } from '../../src/bookings.ts';
import { createPools } from '../../src/db.ts';
import { appDatabase, appForTest, openFirst, withNewKey } from '../helpers.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';

const DATABASE = 'booking_test_races'; // Its own, because allAtOnce locks a whole table.
const STATIONS = ['A', 'B', 'C', 'D'];

const SALES = 8; // How many sales one server can work on at the same moment (0024).

/** Several servers that share the database, each with its connections for these kinds of work already open. */
async function openServers(t: TestContext, count: number, ...kinds: ('sales' | 'buyers')[]): Promise<FastifyInstance[]> {
  const pools = Array.from({ length: count }, () => createPools(appDatabase(DATABASE)));
  await openFirst(...pools.flatMap((each) => kinds.map((kind) => each[kind])));
  return pools.map((each) => appForTest(t, appDatabase(DATABASE), each));
}

const buy = (server: FastifyInstance, train: string, from: string, to: string) => server.inject({
  method: 'POST', url: '/bookings', headers: withNewKey(),
  payload: { train, date: DATE, class: 'SL', from, to, passengerName: 'Asha' },
});

/** Counts answers, such as { "201": 1, "409": 1 }. */
async function countAnswers(answers: Promise<{ statusCode: number }>[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const { statusCode } of await Promise.all(answers)) counts[statusCode] = (counts[statusCode] ?? 0) + 1;
  return counts;
}

/** Holds new sales back until this many are waiting, then lets them all go at the same moment. */
async function allAtOnce(most: number, start: () => Promise<{ statusCode: number }>[]): Promise<Record<string, number>> {
  return asOwner(async (owner) => {
    await owner.query('BEGIN');
    await owner.query('LOCK TABLE bookings IN SHARE MODE'); // Reading goes on, writing waits.
    const counts = countAnswers(start());
    const deadline = Date.now() + 1500; // Less than the 2 seconds after which PostgreSQL gives up on the buyers.
    for (let waiting = 0; waiting < most; await sleep(5)) {
      if (Date.now() > deadline) throw new Error('gave up waiting for the buyers');
      const { rowCount } = await owner.query("SELECT FROM pg_locks WHERE relation = 'bookings'::regclass AND NOT granted");
      waiting = rowCount ?? 0;
    }
    await owner.query('COMMIT');
    return counts;
  }, DATABASE);
}

/** Runs every round as a test of its own, so that its servers and their connections are closed before the next one. */
async function inRounds(t: TestContext, count: number, round: (t: TestContext) => Promise<void>): Promise<void> {
  for (let number = 1; number <= count; number += 1) await t.test(`round ${number}`, round);
}

test('two buyers of the last berth: one gets it, and the other gets 409', { timeout: 60_000 }, async (t) => {
  await inRounds(t, 20, async (round) => {
    const [server] = await openServers(round, 1, 'sales'); // The first sale on a connection is slower, so new ones overlap more.
    assert.ok(server);
    const train = await addTrain({ stations: STATIONS, berths: 1 }, DATABASE);
    const counts = await allAtOnce(2, () => [buy(server, train, 'A', 'D'), buy(server, train, 'A', 'D')]);
    assert.deepEqual(counts, { 201: 1, 409: 1 });
  });
});

test('twenty buyers on two servers buy all five berths, and nobody gets a 500', { timeout: 60_000 }, async (t) => {
  await inRounds(t, 10, async (round) => {
    const servers = await openServers(round, 2, 'sales');
    const train = await addTrain({ stations: STATIONS, berths: 5 }, DATABASE);
    // The other four wait for a connection.
    const counts = await allAtOnce(2 * SALES, () => servers.flatMap((server) =>
      Array.from({ length: 10 }, () => buy(server, train, 'A', 'D'))));
    assert.deepEqual(counts, { 201: 5, 409: 15 });
  });
});

test('I1: bookings racing with repeated cancellations never sell a berth twice, and every answer is true', {
  timeout: 60_000,
}, async (t) => {
  const servers = await openServers(t, 2, 'sales', 'buyers');
  const train = await addTrain({ stations: STATIONS, berths: 2 }, DATABASE);
  const active = new Set<string>();
  await Promise.all(Array.from({ length: 6 }, async (_, buyer) => {
    const server = servers[buyer % servers.length];
    assert.ok(server);
    for (let step = 0; step < 8; step += 1) {
      const response = await buy(server, train, STATIONS[step % 3] ?? '', 'D');
      assert.ok([201, 409].includes(response.statusCode), response.body);
      if (response.statusCode !== 201) continue;
      const { id } = response.json<Booking>();
      if (step % 4 === 3) { // Keep every fourth booking. Cancel the others, twice at the same moment.
        active.add(id);
        continue;
      }
      const repeats = await Promise.all(servers.map((each) => each.inject({ method: 'POST', url: `/bookings/${id}/cancel` })));
      assert.deepEqual(repeats.map((repeat) => repeat.statusCode), [200, 200]);
    }
  }));
  const { rows } = await asOwner((owner) => owner.query<{ id: string; berth: number; from: number; to: number }>(`
    SELECT id, berth_id AS berth, from_stop AS "from", to_stop AS "to"
    FROM bookings WHERE train_number = $1 AND cancelled_at IS NULL`, [train]), DATABASE);
  assert.ok(active.size > 0, 'nothing was sold, so this proves nothing');
  assert.deepEqual(rows.map(({ id }) => id).sort(), [...active].sort());
  for (const a of rows) {
    for (const b of rows) assert.ok(a.id === b.id || a.berth !== b.berth || a.to <= b.from || b.to <= a.from, 'a berth was sold twice');
  }
});
