// Attacks on the waiting room (0022): people who came first and still end up behind others, and a line that only looks long.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp } from '../../src/app.ts';
import { createPool, createPools, type ImpatientPool } from '../../src/db.ts';
import { migrate } from '../../src/migrate.ts';
import { WaitingRoom, type Numbers } from '../../src/waiting-room.ts';
import { PASSWORDS, PAYMENT_SECRET, QUEUE_SECRET, appDatabase, openFirst, withDatabase } from '../helpers.ts';
import { DATE, addTrain, asOwner } from '../trains.ts';

const DATABASE = 'booking_test_room_attack'; // Its own, because there is only one line for each database.
const drop = () => asOwner((owner) => owner.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`), 'postgres');

before(async () => {
  await drop();
  await asOwner((owner) => owner.query(`CREATE DATABASE ${DATABASE}`), 'postgres');
  await migrate(withDatabase(DATABASE), PASSWORDS);
  await asOwner((owner) => owner.query('CREATE SEQUENCE test_trains'), DATABASE);
});
after(drop);

/** The real server with a line that nobody stands in, as after a crash of the one before. */
async function openServer(t: TestContext, perSecond: number, berths = 50) {
  await asOwner((owner) => owner.query('UPDATE waiting_room SET door = given, reserved = greatest(reserved, given + 100)'), DATABASE);
  const pools = createPools(appDatabase(DATABASE));
  const app = buildApp({ pools, logger: false, paymentSecret: PAYMENT_SECRET, queue: { perSecond, secret: QUEUE_SECRET } });
  t.after(() => app.close());
  const train = await addTrain({ stations: ['A', 'B', 'C'], berths }, DATABASE);
  const buy = (key: string = randomUUID(), ticket?: unknown, change: object = {}) => app.inject({
    method: 'POST', url: '/bookings', headers: { 'idempotency-key': key, ...(typeof ticket === 'string' && { 'queue-ticket': ticket }) },
    payload: { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha', ...change },
  });
  await app.ready();
  return { pools, buy };
}

/** A room in invented time. Saves always work. A second one with the same numbers is the server after a crash. */
function open(store: Numbers = { door: 0, given: 0, reserved: 0, openSeconds: 0 }, clock = { now: 1_800_000_000_000 }) {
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
  return { room, store, clock, pass };
}

test('after a crash, somebody new is not told to stay away for longer than the real line takes', async () => {
  const crashed = open();
  await crashed.pass(1.5);
  await Promise.all(Array.from({ length: 5_000 }, () => crashed.room.ask(randomUUID(), undefined))); // A sudden crowd, so the reserve is large.
  await crashed.pass(45);
  const { door, given, reserved } = crashed.store;
  assert.ok(given - door <= 600, 'only about 5 seconds of the line are left');
  const next = open(crashed.store, crashed.clock);
  await next.pass(0.2);
  const answer = await next.room.ask(randomUUID(), undefined);
  assert.ok(!answer.turn);
  await next.pass(8);
  assert.ok(next.room.numbers().door >= next.room.numbers().given, 'after 8 seconds nobody is in line any more, so whoever comes now walks straight in');
  assert.ok(answer.askAgainInSeconds <= 8, `told to come back in ${answer.askAgainInSeconds} seconds, because of ${reserved - given} numbers that nobody has`);
});

test('whoever walks straight in and then hears "busy" does not end up behind everybody who came later', { timeout: 20_000 }, async (t) => {
  const { pools, buy } = await openServer(t, 1);
  await openFirst(pools.sales);
  await sleep(1_500); // Nobody waits, and the door may let one person in.
  const taken = await Promise.all(Array.from({ length: pools.sales.options.max }, () => pools.sales.connect()));
  const first = randomUUID();
  const refused = await buy(first).finally(() => { taken.forEach((client) => { client.release(); }); });
  assert.equal(refused.statusCode, 503); // "Please send the same request again in a second, with the same key."
  const later = await Promise.all(Array.from({ length: 20 }, () => buy(randomUUID())));
  const behind = later.filter(({ statusCode }) => statusCode === 202).length;
  assert.ok(behind >= 18, 'the others must have to wait');
  const again = await buy(first, refused.headers['queue-ticket']);
  const { ahead = 0 } = again.json<{ ahead?: number }>();
  assert.ok(ahead <= 1, `came first, and now has ${ahead} people ahead, all of whom came later`);
});

test('nobody hears "queued" when nobody waits, also right after a start', async (t) => {
  const { buy } = await openServer(t, 100);
  assert.equal((await buy()).statusCode, 201);
});

/** Runs something while no sale and no place in line can get a connection. */
async function whileFull<T>(pool: ImpatientPool, work: () => Promise<T>): Promise<T> {
  await openFirst(pool);
  const taken = await Promise.all(Array.from({ length: pool.options.max }, () => pool.connect()));
  return work().finally(() => { taken.forEach((client) => { client.release(); }); });
}
const ticketOf = (answer: LightMyRequestResponse) => {
  const ticket = answer.headers['queue-ticket'];
  assert.ok(typeof ticket === 'string', `${answer.statusCode} without a ticket: ${answer.body}`);
  return ticket;
};
const numberOn = (answer: LightMyRequestResponse) => {
  const number = Number(ticketOf(answer).split('.')[0]);
  assert.ok(Number.isSafeInteger(number), `no number: ${ticketOf(answer)}`);
  return number;
};
const RENEWED = /^r\d+\./; // A renewed turn has no number in line.

test('every answer to somebody who has a number carries their ticket, and a request that is refused as wrong or answered from memory carries none', { timeout: 20_000 }, async (t) => {
  const { pools, buy } = await openServer(t, 5, 1);
  const buyTheRest = () => buy(undefined, undefined, { from: 'B', to: 'C' }); // Still free, so nobody remembers this journey as sold out.
  const calm = () => sleep(1_000); // So that everybody walks straight in.
  const key = randomUUID();
  const wrong = await buy(undefined, undefined, { class: 'x' });
  assert.deepEqual([wrong.statusCode, wrong.headers['queue-ticket']], [400, undefined]);
  await calm();
  const answers = [await buy(key)];
  await calm();
  answers.push(await buy(key, undefined, { passengerName: 'Meera' }));
  await calm();
  answers.push(await buy());
  const remembered = await buy(); // The server does not even ask for a number (0023).
  assert.deepEqual([remembered.statusCode, remembered.headers['queue-ticket']], [409, undefined]);
  await calm();
  answers.push(await whileFull(pools.sales, buyTheRest));
  await calm();
  await asOwner((owner) => owner.query('ALTER TABLE bookings RENAME TO away'), DATABASE);
  answers.push(await buyTheRest());
  await asOwner((owner) => owner.query('ALTER TABLE away RENAME TO bookings'), DATABASE);
  answers.push(...await Promise.all([buyTheRest(), buyTheRest()]));
  assert.deepEqual(answers.slice(0, 5).map(({ statusCode }) => statusCode), [201, 422, 409, 503, 500]);
  assert.ok(answers.some(({ statusCode }) => statusCode === 202));
  const withNumber = answers.filter(({ statusCode }) => statusCode !== 503);
  assert.equal(new Set(withNumber.map(numberOn)).size, answers.length - 1, 'everybody must have a number of their own');
  assert.ok(answers.filter(({ statusCode }) => statusCode === 503).every((answer) => RENEWED.test(ticketOf(answer))));
  const queued = answers.find(({ statusCode }) => statusCode === 202);
  assert.equal(queued?.headers['queue-ticket'], queued?.json<{ ticket: string }>().ticket);
});

test('"busy" starts the minute of a turn anew, also for whoever wants to join a waitlist, and no other answer does', { timeout: 20_000 }, async (t) => {
  const { pools, buy } = await openServer(t, 20, 1);
  const owner = randomUUID();
  const sold = await buy(owner);
  assert.equal(sold.statusCode, 201);
  await sleep(500);
  const key = randomUUID();
  const first = await buy(key);
  assert.equal(first.statusCode, 409);
  for (const [change, statusCode] of [[{}, 201], [{ passengerName: 'Meera' }, 422]] as const) {
    const again = await buy(owner, sold.headers['queue-ticket'], change);
    assert.deepEqual([again.statusCode, numberOn(again)], [statusCode, numberOn(sold)]);
  }
  const busy = await whileFull(pools.joining, () => buy(key, first.headers['queue-ticket'], { waitlist: true }));
  assert.equal(busy.statusCode, 503);
  assert.match(ticketOf(busy), RENEWED);
  await sleep(1_200);
  const later = await whileFull(pools.joining, () => buy(key, ticketOf(busy), { waitlist: true }));
  assert.ok(Number(/\d+/.exec(ticketOf(later))?.[0]) > Number(/\d+/.exec(ticketOf(busy))?.[0]), 'the turn must count from now on');
  assert.equal((await buy(key, busy.headers['queue-ticket'], { waitlist: true })).statusCode, 201);
});

test('SEC-046: after somebody wrote huge numbers, the owner can open the door again as record 0022 says', { timeout: 20_000 }, async (t) => {
  const huge = 'UPDATE waiting_room SET given = 9007199254740991, reserved = 9007199254740991';
  const record = await readFile('docs/decisions/0022-waiting-room.md', 'utf8');
  const recipe = /-c "(ALTER TABLE waiting_room .+)"/.exec(record)?.[1] ?? assert.fail('0022 must say how');
  const app = createPool(appDatabase(DATABASE));
  await app.query(huge).finally(() => app.end());
  await asOwner((owner) => owner.query(recipe), DATABASE);
  const { buy } = await openServer(t, 100);
  assert.equal((await buy()).statusCode, 201);
  await assert.rejects(asOwner((owner) => owner.query('UPDATE waiting_room SET door = 0, given = 0, reserved = 0'), DATABASE), /never go down/);
});
