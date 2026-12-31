// Attack on "Nor whose booking is just being made" (0023): two copies of one request that both take the usual way. Needs no database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildApp } from '../../src/app.ts';
import type { Pools } from '../../src/db.ts';
import { PAYMENT_SECRET, QUEUE_SECRET } from '../helpers.ts';

const RUN = { rows: [{ runId: 1, fromStop: 0, toStop: 1 }] };
const NOTHING_FREE = { rows: [{ id: null, reused: false, sawFreeBerth: false }] };
const A_BERTH = { rows: [{
  id: randomUUID(), status: 'held', train: '12951', date: '2030-06-15', from: 'A', to: 'B', class: 'SL', coach: 'S1', berth: 1, farePaise: 100,
  holdExpiresAt: '2030-01-01T00:00:00.000Z', reused: false, sawFreeBerth: true,
}] };

test('I3: a copy does not hear "sold out" while another copy of the same request is still looking for a berth, and gets one', { timeout: 10_000 }, async (t) => {
  const connection = Promise.withResolvers<undefined>(); // The first copy waits for it, because all the others are in use.
  let berthIsFree = false;
  let calls = 0;
  const sell = (text: string) => Promise.resolve(!text.includes('INSERT') ? RUN : berthIsFree ? A_BERTH : NOTHING_FREE);
  const fake = (query: (text: string) => Promise<unknown>, connect: () => Promise<unknown> = () => Promise.resolve()) => Object.assign(new EventEmitter(), {
    waiting: 0, options: { max: 8 }, query, end: () => Promise.resolve(), connect: async () => {
      await connect();
      return { query, release: () => undefined };
    },
  });
  const nothing = () => Promise.resolve({ rows: [], rowCount: 0 });
  const pools = {
    sales: fake(sell, async () => {
      calls += 1;
      if (calls === 1) await connection.promise;
    }),
    memory: fake(nothing), joining: fake(nothing), buyers: fake(nothing), payments: fake(nothing), health: fake(nothing),
    queue: fake((text) => Promise.resolve(text.startsWith('SELECT') ? { rows: [{ door: '0', given: '0', reserved: '0', openSeconds: '0' }] } : { rowCount: 1 })),
  };
  const app = buildApp({ pools: pools as unknown as Pools, logger: false, paymentSecret: PAYMENT_SECRET, queue: { perSecond: 100, secret: QUEUE_SECRET } });
  t.after(() => app.close());
  await app.ready();
  const key = randomUUID();
  const come = () => app.inject({
    method: 'POST', url: '/bookings', headers: { 'idempotency-key': key }, payload: { train: '12951', date: '2030-06-15', class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' },
  });
  await sleep(150);
  const first = come(); // Its connection to the buyer breaks, but the server goes on with it.
  await sleep(150);
  const second = come(); // So the phone sends it again, and this is the only answer that the buyer hears.
  await sleep(150);
  berthIsFree = true; // Somebody cancels.
  connection.resolve(undefined);
  assert.equal((await first).statusCode, 201);
  assert.equal((await second).statusCode, 201, 'the buyer heard "sold out", and got a berth that they do not know of');
});
