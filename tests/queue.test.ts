// The waiting room (0022) through the real server and the real database: what a buyer hears, and that nothing about bookings changes.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.ts';
import type { Booking } from '../src/bookings.ts';
import { createPools } from '../src/db.ts';
import { DEAD_DATABASE_URL, PAYMENT_SECRET, QUEUE_SECRET, appDatabase, openFirst, sendPayment } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const DATABASE = 'booking_test_queue'; // Its own, because all servers on one database share the row with the numbers, and a test here locks it.

interface Queued { status: string; ahead: number; askAgainInSeconds: number; ticket: string }
const isQueued = ({ statusCode }: LightMyRequestResponse) => statusCode === 202;
const isWarning = (line: string) => line.includes('"level":40') && line.includes('a statement took longer than its limit');
const savedNumbers = () => asOwner(async (owner) => {
  const { rows: [row] } = await owner.query<{ door: string; given: string }>('SELECT door, given FROM waiting_room');
  return { door: Number(row?.door), given: Number(row?.given) };
}, DATABASE);

async function setUp(t: TestContext, { perSecond = 5, berths = 50 } = {}) {
  await asOwner((owner) => owner.query('UPDATE waiting_room SET door = reserved, given = reserved'), DATABASE); // The crowd of the test before has gone home.
  const log: string[] = [];
  const pools = createPools(appDatabase(DATABASE));
  const app = buildApp({ pools, paymentSecret: PAYMENT_SECRET, queue: { perSecond, secret: QUEUE_SECRET }, logger: { level: 'info', stream: { write: (line: string) => { log.push(line); } } } });
  t.after(() => app.close());
  const train = await addTrain({ stations: ['A', 'B'], berths }, DATABASE);
  const buy = (key: string = randomUUID(), ticket?: string, change: object = {}) => app.inject({
    method: 'POST', url: '/bookings', headers: { 'idempotency-key': key, ...(ticket !== undefined && { 'queue-ticket': ticket }) },
    payload: { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha', ...change },
  });
  /** Asks again with the latest ticket until something else than "queued" comes. */
  const wait = async (key: string = randomUUID(), ticket?: string, change?: object): Promise<LightMyRequestResponse> => {
    for (;;) {
      const answer = await buy(key, ticket, change);
      if (!isQueued(answer)) return answer;
      ({ ticket } = answer.json<Queued>());
      await sleep(50);
    }
  };
  const crowd = (people: number, change?: object) => Promise.all(Array.from({ length: people }, () => buy(undefined, undefined, change)));
  assert.equal((await wait()).statusCode, 201);
  return { app, pools, train, buy, wait, crowd, log };
}

test('in a crowd, people hear how many are ahead, get a ticket, and get their berth when their turn comes', { timeout: 20_000 }, async (t) => {
  const { pools, buy, wait } = await setUp(t);
  await openFirst(pools.sales); // Several may walk in at the same moment.
  const keys = Array.from({ length: 15 }, () => randomUUID());
  const first = await Promise.all(keys.map((key) => buy(key)));
  assert.ok(first.filter(isQueued).length >= 14, 'nearly all of them must have to wait');
  for (const answer of first.filter(isQueued)) {
    const body = answer.json<Queued>();
    assert.deepEqual([Object.keys(body).sort(), body.status], [['ahead', 'askAgainInSeconds', 'status', 'ticket'], 'queued']);
    assert.equal(answer.headers['retry-after'], String(body.askAgainInSeconds));
  }
  const last = await Promise.all(keys.map((key, i) => wait(key, first[i] && isQueued(first[i]) ? first[i].json<Queued>().ticket : undefined)));
  assert.deepEqual(new Set(last.map(({ statusCode }) => statusCode)), new Set([201]));
  assert.equal(new Set(last.map((answer) => answer.json<Booking>().id)).size, keys.length);
});

test('I3: a repeat after a lost answer gets the same booking, with the ticket at once, and without it after a new wait', { timeout: 20_000 }, async (t) => {
  const { buy, wait, crowd } = await setUp(t);
  await crowd(5);
  const key = randomUUID();
  const { ticket } = (await buy(key)).json<Queued>();
  const mine = (await wait(key, ticket)).json<Booking>();
  await crowd(5);
  const again = await buy(key.toUpperCase(), ticket); // The same key for the database, so also for the ticket.
  assert.deepEqual([again.statusCode, again.json<Booking>().id], [201, mine.id]);
  const lost = await buy(key); // The phone was restarted, and has only the key.
  assert.equal(lost.statusCode, 202);
  assert.equal((await wait(key, lost.json<Queued>().ticket)).json<Booking>().id, mine.id);
});

test('the ticket of somebody else is worth nothing', async (t) => {
  const { buy, crowd } = await setUp(t, { perSecond: 1 });
  const first = (await crowd(10)).find(isQueued)?.json<Queued>();
  assert.ok(first && first.ahead <= 1);
  const answer = await buy(randomUUID(), first.ticket);
  assert.ok(isQueued(answer) && answer.json<Queued>().ahead >= 7, answer.body);
});

test('whoever wants to wait for a berth goes through the room as well', { timeout: 20_000 }, async (t) => {
  const { wait, crowd } = await setUp(t, { berths: 1 });
  assert.ok((await crowd(4, { waitlist: true })).some(isQueued));
  const answer = await wait(undefined, undefined, { waitlist: true });
  assert.deepEqual([answer.statusCode, answer.json<Booking>().status], [201, 'waiting']);
});

test('paying, reading, cancelling and /health do not wait behind the crowd', { timeout: 20_000 }, async (t) => {
  const { app, wait, crowd } = await setUp(t, { perSecond: 1 });
  const mine = (await wait()).json<Booking>();
  assert.ok((await crowd(20)).filter(isQueued).length >= 19);
  assert.equal((await sendPayment(app, { paymentId: randomUUID(), bookingId: mine.id, amountPaise: mine.farePaise ?? 0 })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/bookings/${mine.id}` })).json<Booking>().status, 'confirmed');
  assert.equal((await app.inject({ method: 'POST', url: `/bookings/${mine.id}/cancel` })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/health' })).statusCode, 200);
});

test('a request that is wrong is refused at once, and takes no number', async (t) => {
  const { buy, crowd } = await setUp(t, { perSecond: 1 });
  await crowd(3);
  const before = (await buy()).json<Queued>().ahead;
  for (let i = 0; i < 10; i += 1) assert.equal((await buy(undefined, undefined, { train: 'x' })).statusCode, 400);
  assert.equal((await buy(undefined, 'x'.repeat(201))).statusCode, 400);
  assert.ok((await buy()).json<Queued>().ahead <= before + 1);
});

test('somebody whose turn has come hears "busy" while no connection is free, nobody walks straight in, and the ticket stays good', { timeout: 20_000 }, async (t) => {
  const { buy, wait, crowd, pools } = await setUp(t);
  await crowd(5);
  const key = randomUUID();
  const { ticket } = (await buy(key)).json<Queued>();
  await sleep(2_000); // The turn has come meanwhile.
  await openFirst(pools.sales);
  const clients = await Promise.all(Array.from({ length: pools.sales.options.max }, () => pools.sales.connect()));
  try {
    const waiting = Array.from({ length: pools.sales.options.max }, () => pools.sales.connect().then((client) => client.release(), () => undefined));
    const newcomer = await buy();
    assert.ok(isQueued(newcomer), 'nobody waits, but nobody walks straight in either, so somebody new gets a ticket and not "busy"');
    const refused = await buy(key, ticket);
    assert.deepEqual([refused.statusCode, refused.json<{ error: string }>().error], [503, 'busy']);
    await Promise.all(waiting);
  } finally { clients.forEach((client) => client.release()); }
  assert.equal((await wait(key, ticket)).statusCode, 201);
});

test('whoever waits too long for their turn to join a blocked line hears "busy" and keeps their place in the room, and it costs no connection', { timeout: 20_000 }, async (t) => {
  const { wait, pools, log } = await setUp(t, { perSecond: 100 });
  const full = await addTrain({ stations: ['A', 'B'], berths: 0 }, DATABASE);
  const change = { train: full, waitlist: true };
  let opened = 0;
  pools.joining.on('connect', () => { opened += 1; });
  const key = randomUUID();
  const refused = await asOwner(async (slow) => {
    await slow.query('BEGIN');
    await slow.query("SELECT take_turn((SELECT id FROM runs WHERE train_number = $1), 'SL')", [full]);
    const start = performance.now();
    const answer = await wait(key, undefined, change);
    assert.ok(performance.now() - start >= 2_000, 'it did not wait for the turn');
    await slow.query('ROLLBACK');
    return answer;
  }, DATABASE);
  assert.deepEqual([refused.statusCode, refused.json<{ error: string }>().error], [503, 'busy']);
  assert.equal(log.filter(isWarning).length, 1); // One line, as for every refusal, but one that stands out (SEC-051).
  const joined = await wait(key, String(refused.headers['queue-ticket']), change);
  assert.deepEqual([joined.statusCode, joined.json<Booking>().status], [201, 'waiting']);
  assert.equal(opened, 1);
});

test('SEC-049: whoever repeats their own booking over 24 connections uses one connection for sales, and everybody else is served as before', { timeout: 20_000 }, async (t) => {
  const { buy, wait, pools } = await setUp(t, { perSecond: 100 });
  await openFirst(pools.sales);
  const key = randomUUID();
  const mine = await wait(key);
  assert.equal(mine.statusCode, 201);
  let repeats = 0;
  let goesOn = true;
  const flood = Array.from({ length: 24 }, async (_, i) => {
    const same = i % 2 === 0 ? key : key.toUpperCase();
    for (; goesOn; repeats += 1) assert.deepEqual((await buy(same, String(mine.headers['queue-ticket']))).json(), mine.json());
  });
  let most = 0;
  for (let i = 0; i < 25; i += 1) {
    await sleep(20);
    most = Math.max(most, pools.sales.totalCount - pools.sales.idleCount + pools.sales.waiting);
  }
  for (let i = 0; i < 10; i += 1) assert.equal((await wait()).statusCode, 201);
  goesOn = false;
  await Promise.all(flood);
  t.diagnostic(`${repeats} repeats, at most ${most} connections used or waited for`);
  assert.ok(repeats > 240, 'that was no flood');
  assert.equal(most, 1);
});

test('a server without a database hears nobody out, whether they have a ticket or not, and does not wait for it to start', { timeout: 10_000 }, async (t) => {
  const { crowd } = await setUp(t, { perSecond: 1 });
  const ticket = (await crowd(5)).find(isQueued)?.json<Queued>().ticket;
  const app = buildApp({ pools: createPools(DEAD_DATABASE_URL), logger: false, paymentSecret: PAYMENT_SECRET, queue: { perSecond: 1, secret: QUEUE_SECRET } });
  t.after(() => app.close());
  for (const headers of [{}, { 'queue-ticket': ticket }]) {
    const answer = await app.inject({
      method: 'POST', url: '/bookings', headers: { 'idempotency-key': randomUUID(), ...headers }, payload: { train: '12345', date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' },
    });
    assert.deepEqual([answer.statusCode, answer.json<{ error: string }>().error], [503, 'busy']);
  }
});

test('a save that hangs does not hold up /health, stops the door, and the door opens again by itself', { timeout: 20_000 }, async (t) => {
  const { app, crowd, wait, log } = await setUp(t);
  const told = (text: string) => log.some((line) => line.includes(text));
  await asOwner(async (slow) => {
    await slow.query('BEGIN');
    await slow.query('SELECT FROM waiting_room FOR UPDATE'); // Every save now waits for this.
    await crowd(3);
    while (!told('its door has stopped')) {
      const start = performance.now();
      assert.equal((await app.inject({ method: 'GET', url: '/health' })).statusCode, 200);
      assert.ok(performance.now() - start < 400, '/health had to wait for the save');
      await sleep(50);
    }
    await slow.query('ROLLBACK');
  }, DATABASE);
  assert.equal((await wait()).statusCode, 201);
  assert.ok(told('open again'));
});

test('a slow /health does not keep the numbers from being saved', { timeout: 20_000 }, async (t) => {
  const { crowd, pools } = await setUp(t, { perSecond: 20 });
  await openFirst(pools.sales);
  const health = await pools.health.connect();
  try {
    const before = await savedNumbers();
    const answers = [...await crowd(9), ...await crowd(9)];
    await sleep(1_500);
    assert.ok(answers.every(({ statusCode }) => statusCode !== 503), 'the reserve must not run out');
    const after = await savedNumbers();
    assert.ok(after.door >= before.door + 18 && after.given >= before.given + 18, JSON.stringify({ before, after }));
  } finally { health.release(); }
});

test('tickets keep their order when the server is started anew', { timeout: 20_000 }, async (t) => {
  const { crowd } = await setUp(t, { perSecond: 1 });
  await crowd(20);
  const key = randomUUID();
  const second = await setUpAgain(t, key);
  assert.ok(second.ahead > 15, `only ${second.ahead} are ahead of somebody who came after the start`);
});
/** A second server on the same database, as after a restart, and what somebody new hears there. */
async function setUpAgain(t: TestContext, key: string): Promise<Queued> {
  const app = buildApp({ pools: createPools(appDatabase(DATABASE)), logger: false, paymentSecret: PAYMENT_SECRET, queue: { perSecond: 1, secret: QUEUE_SECRET } });
  t.after(() => app.close());
  const answer = await app.inject({ method: 'POST', url: '/bookings', headers: { 'idempotency-key': key }, payload: { train: '12345', date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' } });
  assert.equal(answer.statusCode, 202, answer.body);
  return answer.json<Queued>();
}

test('the server can neither lower the saved numbers, nor remove them, nor add others', async (t) => {
  const { pools: { buyers } } = await setUp(t);
  await assert.rejects(buyers.query('UPDATE waiting_room SET door = door - 1'), /never go down/);
  for (const number of ['given', 'reserved', 'open_seconds']) await assert.rejects(buyers.query(`UPDATE waiting_room SET ${number} = ${number} - 1`), /never go down/);
  for (const sql of ['DELETE FROM waiting_room', 'TRUNCATE waiting_room', 'INSERT INTO waiting_room DEFAULT VALUES', 'UPDATE waiting_room SET only_row = true']) {
    await assert.rejects(buyers.query(sql), /permission denied/, sql);
  }
  for (const change of ['door = given + 1', 'given = reserved + 1', 'reserved = 9007199254740992', 'open_seconds = 9007199254740992']) await assert.rejects(buyers.query(`UPDATE waiting_room SET ${change}`), /violates check constraint/, change);
});

test('the log holds neither a ticket nor a key', async (t) => {
  const { buy, crowd, log } = await setUp(t, { perSecond: 1 });
  await crowd(3);
  const key = randomUUID();
  const { ticket } = (await buy(key)).json<Queued>();
  await buy(key, ticket);
  assert.ok(log.length > 0);
  assert.ok(!log.some((line) => line.includes(ticket) || line.includes(key)));
});

test('while a whole table is locked, a buyer hears "busy" and not an error, whichever step meets the lock', { timeout: 20_000 }, async (t) => {
  const { train, wait, log } = await setUp(t, { perSecond: 100 });
  for (const table of ['bookings', 'runs']) {
    log.length = 0;
    const key = randomUUID();
    const refused = await asOwner(async (slow) => {
      await slow.query('BEGIN');
      await slow.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      const answer = await wait(key);
      await slow.query('ROLLBACK');
      return answer;
    }, DATABASE);
    assert.deepEqual([refused.statusCode, refused.json<{ error: string }>().error], [503, 'busy'], table);
    assert.equal(log.filter(isWarning).length, 1, table);
    const { rows } = await asOwner((owner) => owner.query('SELECT FROM bookings WHERE idempotency_key = $1', [key]), DATABASE);
    assert.equal(rows.length, 0, table);
    const booked = await wait(key, String(refused.headers['queue-ticket']));
    assert.deepEqual([booked.statusCode, booked.json<Booking>().train], [201, train], table);
  }
});

test('ordinary crowding is no warning', { timeout: 10_000 }, async (t) => {
  const { pools, wait, log } = await setUp(t, { perSecond: 100 });
  const taken = await Promise.all(Array.from({ length: 8 }, () => pools.sales.connect()));
  const refused = await wait();
  for (const client of taken) client.release();
  assert.deepEqual([refused.statusCode, refused.json<{ error: string }>().error], [503, 'busy']);
  assert.ok(log.some((line) => line.includes('"level":30') && line.includes('too busy')));
  assert.ok(!log.some((line) => /"level":[456]0/.test(line)), log.join(''));
});
