// Attacks on the renewed turn (0022) and on "Nor whose booking is just being made" (0023). None of these needs a database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildApp } from '../../src/app.ts';
import type { Pools } from '../../src/db.ts';
import { WaitingRoom, type Numbers } from '../../src/waiting-room.ts';
import { PAYMENT_SECRET, QUEUE_SECRET } from '../helpers.ts';

/** A room in invented time that lets 100 people in per second. Saves always work, and the sales are never busy, as when only the joining of a waitlist is stuck. */
async function open() {
  const store: Numbers = { door: 0, given: 0, reserved: 0, openSeconds: 0 };
  const clock = { now: 1_800_000_000_000 };
  const room = new WaitingRoom({
    perSecond: 100, secret: QUEUE_SECRET, now: () => clock.now, isBusy: () => false,
    load: () => Promise.resolve({ ...store }), save: (numbers) => Promise.resolve(Object.assign(store, numbers)),
  });
  const pass = async (seconds: number) => {
    for (let tenths = Math.round(seconds * 10); tenths > 0; tenths -= 1) {
      clock.now += 100;
      await room.tick();
    }
  };
  await pass(1.5);
  return { room, pass };
}

test('a turn renewed with "busy" is still a turn a second later, also if the last one in line has just left', async () => {
  const { room, pass } = await open();
  const line: { key: string; ticket: string }[] = [];
  for (let tenth = 0; tenth < 50; tenth += 1) { // 150 people a second for five seconds, so the reserve stays small.
    for (let i = 0; i < 15; i += 1) {
      const key = randomUUID();
      line.push({ key, ticket: (await room.ask(key, undefined)).ticket });
    }
    await pass(0.1);
  }
  const [leaves, inTurn] = [line.at(-1), line.at(-200)];
  assert.ok(leaves && inTurn);
  room.leave(leaves.key, leaves.ticket); // They have heard "sold out" from memory.
  await pass(4.5); // Now the door has reached the end of the line, which is the empty number.
  assert.equal((await room.ask(inTurn.key, inTurn.ticket)).turn, true);
  const renewed = room.renew(inTurn.key, inTurn.ticket); // What a "busy" answer does.
  for (let i = 0; i < 300; i += 1) await room.ask(randomUUID(), undefined);
  await pass(1);
  const answer = await room.ask(inTurn.key, renewed);
  assert.equal(answer.turn, true, `they stand in line again, behind ${answer.turn ? 0 : answer.ahead} people who came later or were in their turn too`);
});

test('a turn renewed with "busy" stays open for a minute and a half, also if nobody new comes meanwhile', async () => {
  const { room, pass } = await open();
  const key = randomUUID();
  let { ticket } = await room.ask(key, undefined);
  for (let time = 1; time <= 4; time += 1) { // They ask again after 80 seconds each time.
    ticket = room.renew(key, ticket);
    await pass(80);
    assert.equal((await room.ask(key, ticket)).ticket, ticket, `the ticket from the "busy" answer number ${time} counted as none after 80 seconds`);
  }
});

const RUN = { rows: [{ runId: 1, fromStop: 0, toStop: 1 }] };
const NOTHING_FREE = { rows: [{ id: null, reused: false, sawFreeBerth: false }] };

test('I3: a copy of a request that is held up at the door does not hear "sold out" while the first one gets its berth', { timeout: 20_000 }, async (t: TestContext) => {
  const booked = new Set<string>();
  const searching = Promise.withResolvers<undefined>(); // The search of the buyer who finds nothing.
  const saving = Promise.withResolvers<undefined>(); // The next save of the numbers of the waiting room.
  let slowSaves = false;
  const findsNothing = randomUUID();
  const fake = (query: (text: string, values: unknown[]) => Promise<unknown>) => Object.assign(new EventEmitter(), {
    waiting: 0, options: { max: 8 }, query, end: () => Promise.resolve(), connect: () => Promise.resolve({ query, release: () => undefined }),
  });
  const pools = {
    sales: fake(async (text, values) => {
      if (!text.includes('INSERT')) return RUN;
      const key = String(values[6]);
      if (key === findsNothing) {
        await searching.promise;
        return NOTHING_FREE;
      }
      booked.add(key);
      return { rows: [{ id: randomUUID(), status: 'held', train: '12951', date: '2030-06-15', from: 'A', to: 'B', class: 'SL', coach: 'S1', berth: 1, farePaise: 100, holdExpiresAt: '2030-01-01T00:00:00.000Z', reused: false, sawFreeBerth: true }] };
    }),
    memory: fake((text, values) => Promise.resolve(text.includes('unnest') ? { rows: [{ soldOut: true }] } : { rows: (values[0] as string[]).filter((key) => booked.has(key)).map((key) => ({ key })) })),
    queue: fake(async (text) => {
      if (text.startsWith('SELECT')) return { rows: [{ door: '0', given: '0', reserved: '0', openSeconds: '0' }] };
      if (slowSaves) await saving.promise;
      return { rowCount: 1 };
    }),
    joining: fake(() => Promise.resolve(RUN)), buyers: fake(() => Promise.resolve(RUN)), payments: fake(() => Promise.resolve(RUN)), health: fake(() => Promise.resolve(RUN)),
  };
  const app = buildApp({ pools: pools as unknown as Pools, logger: false, paymentSecret: PAYMENT_SECRET, queue: { perSecond: 5, secret: QUEUE_SECRET } });
  t.after(() => app.close());
  await app.ready();
  const come = (key: string) => app.inject({
    method: 'POST', url: '/bookings', headers: { 'idempotency-key': key }, payload: { train: '12951', date: '2030-06-15', class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' },
  });
  const nothing = come(findsNothing); // Is in, and searches.
  await sleep(300);
  slowSaves = true;
  let first = '';
  let one: ReturnType<typeof come> | undefined;
  for (let i = 0; i < 20 && !one; i += 1) { // Others use up the reserve of numbers, until somebody has to wait at the door for the next ones.
    first = randomUUID();
    const answer = come(first);
    const waits = await Promise.race([answer.then(() => false), sleep(150, true)]);
    if (waits) one = answer;
    else await sleep(250);
  }
  assert.ok(one, 'the first copy must be waiting at the door');
  searching.resolve(undefined);
  assert.equal((await nothing).statusCode, 409); // From now on the journey is remembered as sold out. A moment later, somebody cancels.
  const second = come(first); // The connection of the first copy broke, so the phone sends it again.
  await sleep(300); // Long enough to hear "sold out" from memory. If not, the copy waits at the door too.
  saving.resolve(undefined);
  assert.equal((await one).statusCode, 201);
  const copy = await second;
  assert.ok([201, 202].includes(copy.statusCode), `the buyer got a berth, and heard ${copy.body}`); // The booking, or that they stand in line. Not "sold out".
});
