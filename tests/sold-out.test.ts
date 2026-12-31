// "Sold out" from memory (0023): first the memory alone, with a clock of its own, then through the real server and the real database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { LightMyRequestResponse } from 'fastify';
import type { PoolClient } from 'pg';
import { buildApp } from '../src/app.ts';
import { book, tryToBook, type Booking } from '../src/bookings.ts';
import { Busy, createPool, createPools } from '../src/db.ts';
import { MOST, SoldOut, findSoldOut, lookForKeys, type Place } from '../src/sold-out.ts';
import { DATABASE_URL, PAYMENT_SECRET, QUEUE_SECRET, openFirst } from './helpers.ts';
import { DATE, addTrain, asOwner } from './trains.ts';

const JOURNEY = { train: '12345', date: DATE, class: 'SL', from: 'A', to: 'B' };
const PLACE: Place = { runId: 1, train: '12345', class: 'SL', fromStop: 0, toStop: 1 };

/** A memory whose clock only the test moves, and whose searches end when the test says so. */
function open() {
  let now = 1_000_000;
  const searches: { places: Place[]; answer: (soldOut: boolean) => Promise<void>; fail: (error?: Error) => Promise<void> }[] = [];
  const problems: unknown[] = [];
  const memory = new SoldOut({
    now: () => now,
    tell: (problem) => { problems.push(problem); },
    search: (places) => new Promise((resolve, reject) => {
      searches.push({
        places,
        answer: async (soldOut) => { resolve(places.map(() => soldOut)); await sleep(0); },
        fail: async (error = new Error('the database is away')) => { reject(error); await sleep(0); },
      });
    }),
  });
  const last = () => searches.at(-1) ?? assert.fail('nobody has searched');
  return { memory, searches, problems, last, learn: (startedAt = now, wanted = JOURNEY, runId = 1) => { memory.learn(wanted, { ...PLACE, runId }, startedAt); }, now: () => now, pass: (milliseconds: number) => { now += milliseconds; } };
}

test('"sold out" is remembered for one journey in one class, for two seconds from the start of the search', () => {
  const { memory, learn, pass } = open();
  assert.equal(memory.has(JOURNEY), false);
  learn();
  assert.equal(memory.has(JOURNEY), true);
  for (const change of [{ train: '12346' }, { date: '2030-06-16' }, { class: '3A' }, { from: 'C' }, { to: 'C' }]) assert.equal(memory.has({ ...JOURNEY, ...change }), false, JSON.stringify(change));
  pass(1_999);
  assert.equal(memory.has(JOURNEY), true);
  pass(1);
  assert.equal(memory.has(JOURNEY), false);
});

test('the time counts from the start of the search, because a berth may have become free while it ran', async () => {
  const { memory, learn, now, pass, last } = open();
  learn(now() - 1_500);
  pass(600);
  assert.equal(memory.has(JOURNEY), false, 'learnt from a buyer whose search was slow');
  void memory.tick();
  pass(1_500);
  await last().answer(true);
  assert.equal(memory.has(JOURNEY), true);
  pass(600);
  assert.equal(memory.has(JOURNEY), false, 'found by a search of the server that was slow');
});

test('while people ask, the server keeps the answer fresh with one search for everybody, and it can change in both directions', async () => {
  const { memory, learn, pass, searches, last } = open();
  learn();
  for (let second = 1; second <= 20; second += 1) {
    pass(1_000);
    void memory.tick();
    const soldOut = second % 5 !== 0;
    await last().answer(soldOut);
    for (let i = 0; i < 100; i += 1) assert.equal(memory.has(JOURNEY), soldOut, `second ${second}`);
  }
  assert.equal(searches.length, 20);
  assert.deepEqual(last().places, [PLACE]);
});

test('a journey is watched until nobody has asked for 70 seconds, whatever the answer is', async () => {
  for (const soldOut of [true, false]) {
    const { memory, learn, pass, searches, last } = open();
    learn();
    for (let i = 0; i < 60; i += 1) { pass(1_000); void memory.tick(); await last().answer(soldOut); }
    assert.equal(memory.has(JOURNEY), soldOut); // Somebody comes back after the longest pause of the waiting room.
    for (let i = 0; i < 80; i += 1) { pass(1_000); void memory.tick(); await last().answer(soldOut); }
    assert.equal(searches.length, 60 + 69);
    assert.equal(memory.size, 0);
  }
});

test('a search that hangs or fails lets the old answer lapse, and nobody searches twice at once', async () => {
  const { memory, learn, pass, searches, last, problems } = open();
  learn();
  pass(1_000);
  void memory.tick();
  assert.equal(memory.has(JOURNEY), true, 'the others still hear the old answer');
  pass(1_000);
  void memory.tick();
  assert.equal(searches.length, 1);
  assert.equal(memory.has(JOURNEY), false);
  await last().fail();
  for (let i = 0; i < 3; i += 1) { void memory.tick(); await last().fail(); }
  assert.equal(memory.has(JOURNEY), false);
  assert.equal(problems.length, 1, 'one line in the log, and not one each second');
  void memory.tick();
  await last().answer(true);
  assert.equal(memory.has(JOURNEY), true);
  assert.deepEqual([problems.length, problems[1]], [2, undefined]);
});

test('an older search never replaces what a newer one has found', async () => {
  const { memory, learn, now, pass, last } = open();
  learn();
  pass(1_000);
  void memory.tick();
  const slow = last();
  pass(100);
  learn(); // A buyer has just found nothing.
  await slow.answer(false);
  assert.equal(memory.has(JOURNEY), true);
  pass(1_000);
  const before = now();
  pass(10);
  void memory.tick();
  await last().answer(false);
  learn(before);
  assert.equal(memory.has(JOURNEY), false);
});

const TOO_SLOW = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
const onTrain = (runId: number) => ({ ...JOURNEY, train: String(20_000 + runId) });

test('each run is searched by itself, first the one that was asked about last, and after half a second no further search begins', async () => {
  const { memory, learn, pass, searches, last } = open();
  for (const runId of [1, 2, 3]) learn(undefined, onTrain(runId), runId);
  learn(undefined, { ...onTrain(2), to: 'C' }, 2);
  assert.equal(memory.has(onTrain(1)), true);
  pass(1_500);
  void memory.tick();
  pass(100);
  await last().answer(true);
  pass(400);
  await last().answer(true);
  assert.deepEqual(searches.map(({ places }) => places.map(({ runId }) => runId)), [[1], [2, 2]]);
  pass(200);
  assert.deepEqual([1, 2, 3].map((runId) => memory.has(onTrain(runId))), [true, true, false], 'nobody has searched for run 3');
  pass(1_300);
  assert.deepEqual([1, 2].map((runId) => memory.has(onTrain(runId))), [false, true], 'the two seconds of each run count from its own search');
  void memory.tick(); // Run 2 was asked about last, and then run 1.
  await last().answer(true);
  assert.deepEqual(last().places.map(({ runId }) => runId), [1]);
});

test('a run whose search the database cuts off rests for ten seconds, comes last then, and costs the other runs nothing', async () => {
  const { memory, learn, pass, searches, last, problems } = open();
  learn(undefined, onTrain(1), 1);
  learn(undefined, onTrain(2), 2); // Asked about last, so it is searched first.
  const round = async () => {
    const before = searches.length;
    void memory.tick();
    for (let next = searches[before]; next; next = searches[searches.indexOf(next) + 1]) await (next.places[0]?.runId === 2 ? next.fail(TOO_SLOW) : next.answer(true));
    pass(1_000);
    assert.equal(memory.has(onTrain(1)), true);
    memory.has(onTrain(2)); // Still asked about last, all the time.
    return searches.slice(before).map(({ places }) => places[0]?.runId);
  };
  assert.deepEqual(await round(), [2, 1]);
  for (let second = 1; second < 10; second += 1) assert.deepEqual(await round(), [1], `second ${second}`);
  assert.deepEqual(await round(), [1, 2]);
  assert.deepEqual(await round(), [1]);
  assert.equal(memory.has(onTrain(2)), false);
  learn(undefined, onTrain(2), 2);
  assert.equal(memory.has(onTrain(2)), true, 'what a buyer finds still counts');
  assert.equal(problems.length, 1, 'one line in the log');
  pass(10_000);
  void memory.tick();
  await last().answer(true);
  await last().answer(true);
  assert.equal(problems.length, 2);
  assert.equal(problems[1], undefined, 'and one when all is well again');
});

test('any other failure ends the round, because the database is away for every run', async () => {
  const { memory, learn, searches, last } = open();
  for (const runId of [1, 2]) learn(undefined, onTrain(runId), runId);
  void memory.tick();
  await last().fail();
  assert.equal(searches.length, 1);
  void memory.tick();
  assert.deepEqual(last().places.map(({ runId }) => runId), [2], 'and the next round begins as usual');
});

test('at most 200 journeys are watched, and asking for many others does not push out a popular one', () => {
  const { memory, learn } = open();
  learn();
  for (let i = 0; i < MOST * 3; i += 1) {
    learn(undefined, { ...JOURNEY, train: String(20_000 + i) });
    assert.equal(memory.has(JOURNEY), true);
  }
  assert.equal(memory.size, 200);
  assert.equal(memory.has({ ...JOURNEY, train: '20000' }), false);
  assert.equal(memory.has({ ...JOURNEY, train: String(20_000 + MOST * 3 - 1) }), true);
});

test('whoever comes while the server looks for keys shares the next question, and never the one that is running (I3)', async () => {
  const questions: { keys: string[]; answer: (found: string[]) => void; fail: () => void }[] = [];
  const has = lookForKeys((keys) => new Promise((resolve, reject) => {
    questions.push({ keys, answer: (found) => { resolve(new Set(found)); }, fail: () => { reject(new Error('the database is away')); } });
  }));
  const crowd = (...keys: string[]) => Promise.allSettled(keys.map(has));
  const first = crowd('a', 'b');
  await sleep(0);
  const second = crowd('b', 'c', 'c'); // "b" may have got its booking since the first question began.
  await sleep(0);
  assert.deepEqual(questions.map(({ keys }) => keys), [['a', 'b']]);
  questions[0]?.answer(['a']);
  assert.deepEqual(await first, [true, false].map((value) => ({ status: 'fulfilled', value })));
  await sleep(0);
  assert.deepEqual(questions[1]?.keys, ['b', 'c']);
  const third = crowd('d');
  questions[1].fail();
  assert.deepEqual((await second).map(({ status }) => status), ['rejected', 'rejected', 'rejected']);
  await sleep(0);
  const fourth = crowd('e');
  const outcome = await fourth; // The third question hangs.
  assert.ok(outcome[0]?.status === 'rejected' && outcome[0].reason instanceof Busy);
  assert.equal(questions.length, 3, 'never two at once');
  questions[2]?.answer(['d']);
  assert.deepEqual(await third, [{ status: 'fulfilled', value: true }]);
  const fifth = crowd('f');
  await sleep(0);
  questions[3]?.answer([]);
  assert.deepEqual(await fifth, [{ status: 'fulfilled', value: false }]);
});

const error = (answer: LightMyRequestResponse) => [answer.statusCode, answer.json<{ error: string }>().error];

async function setUp(t: TestContext, { berths = 1, perSecond = 1_000 } = {}) {
  await asOwner((owner) => owner.query('UPDATE waiting_room SET door = reserved, given = reserved'));
  const pools = createPools(DATABASE_URL);
  const app = buildApp({ pools, paymentSecret: PAYMENT_SECRET, queue: { perSecond, secret: QUEUE_SECRET }, logger: false });
  t.after(() => app.close());
  const train = await addTrain({ stations: ['A', 'B', 'C'], berths });
  const buy = (key: string = randomUUID(), change: object = {}, ticket?: string) => app.inject({
    method: 'POST', url: '/bookings', headers: { 'idempotency-key': key, ...(ticket !== undefined && { 'queue-ticket': ticket }) },
    payload: { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha', ...change },
  });
  /** The same, but waits in line if it has to. */
  const come = async (key: string = randomUUID(), change?: object) => {
    let answer = await buy(key, change);
    while (answer.statusCode === 202) { await sleep(50); answer = await buy(key, change, answer.json<{ ticket: string }>().ticket); }
    return answer;
  };
  const cancel = async (id: string) => { assert.equal((await app.inject({ method: 'POST', url: `/bookings/${id}/cancel` })).statusCode, 200); };
  /** Sells the train out and makes the server remember it. */
  const sellOut = async () => {
    const mine = await come();
    assert.equal(mine.statusCode, 201);
    assert.deepEqual(error(await come()), [409, 'sold_out']);
    return mine.json<Booking>();
  };
  return { pools, train, buy, come, cancel, sellOut };
}

test('people who hear "sold out" from memory take no number, and need no connection for sales', async (t) => {
  const { pools, buy, come, sellOut } = await setUp(t);
  await openFirst(pools.memory);
  await sellOut();
  const sales = t.mock.method(pools.sales, 'connect');
  const looks = t.mock.method(pools.memory, 'query');
  const answers = await Promise.all(Array.from({ length: 500 }, () => buy()));
  assert.ok(looks.mock.callCount() <= 100, `${looks.mock.callCount()} questions for 500 people`);
  assert.deepEqual(new Set(answers.map((answer) => String(error(answer)))), new Set(['409,sold_out']));
  assert.equal(sales.mock.callCount(), 0);
  assert.ok(answers.every(({ headers }) => headers['queue-ticket'] === undefined));
  assert.equal((await come(undefined, { from: 'B', to: 'C' })).statusCode, 201, 'the same berth is free on another part of the way');
});

test('the server keeps the answer by itself for as long as somebody asks, and finds a free berth within two seconds', { timeout: 20_000 }, async (t) => {
  const { pools, buy, come, cancel, sellOut } = await setUp(t);
  const { id } = await sellOut();
  const sales = t.mock.method(pools.sales, 'connect');
  for (let i = 0; i < 8; i += 1) {
    await sleep(500);
    assert.deepEqual(error(await buy()), [409, 'sold_out']);
  }
  assert.equal(sales.mock.callCount(), 0, 'after four seconds, nobody has had to search for the others');
  await cancel(id);
  await sleep(2_100);
  const answers = await Promise.all(Array.from({ length: 30 }, () => come()));
  assert.equal(answers.filter(({ statusCode }) => statusCode === 201).length, 1); // And I1: it is sold once.
});

test('I3: a repeat after a lost answer gets its booking, also while the journey is remembered as sold out', async (t) => {
  const { come } = await setUp(t);
  const key = randomUUID();
  const { id } = (await come(key)).json<Booking>();
  assert.deepEqual(error(await come()), [409, 'sold_out']);
  const again = await come(key.toUpperCase());
  assert.deepEqual([again.statusCode, again.json<Booking>().id], [201, id]);
  assert.deepEqual(error(await come(key, { passengerName: 'Somebody Else' })), [422, 'key_reused']);
});

test('I3: a copy of a request that is just getting a berth does not hear "sold out"', async (t) => {
  const { pools, buy, come, cancel, sellOut } = await setUp(t);
  const connect = pools.sales.connect.bind(pools.sales) as () => Promise<PoolClient>;
  const held = Promise.withResolvers<undefined>();
  let calls = 0;
  t.mock.method(pools.sales, 'connect', async () => { // The first request has passed the memory, and then waits for its search. query() for the timetable is not counted: it uses a callback.
    calls += 1;
    if (calls === 1) await held.promise;
    return connect();
  });
  t.mock.method(pools.sales, 'query', async (text: string, values: unknown[]) => {
    const client = await connect();
    try { return await client.query(text, values); } finally { client.release(); }
  });
  const key = randomUUID();
  const first = come(key);
  while (calls === 0) await sleep(1);
  const { id } = await sellOut();
  await cancel(id); // The berth is free again, but the memory does not know it yet.
  assert.deepEqual(error(await buy()), [409, 'sold_out']);
  const copy = come(key);
  await sleep(150);
  held.resolve(undefined);
  const answers = await Promise.all([first, copy]);
  assert.deepEqual(answers.map(({ statusCode }) => statusCode), [201, 201]);
  assert.equal(answers[0].json<Booking>().id, answers[1].json<Booking>().id);
});

test('I3: a request does not hear "sold out" if a copy of it got the berth while the server was looking for the key', async (t) => {
  const { pools, buy, come, cancel, sellOut } = await setUp(t);
  const { id } = await sellOut();
  await cancel(id); // The berth is free again, but the memory does not know it yet.
  const look = pools.memory.query.bind(pools.memory) as (text: string, values: unknown[]) => Promise<unknown>;
  const [looked, held] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
  t.mock.method(pools.memory, 'query', async (text: string, values: unknown[]) => {
    const found = await look(text, values);
    if (!text.includes('unnest')) { looked.resolve(undefined); await held.promise; } // Nothing found, but the answer takes a while.
    return found;
  });
  const key = randomUUID();
  const slow = buy(key);
  await looked.promise;
  const copy = await come(key);
  held.resolve(undefined);
  const answer = await slow;
  assert.deepEqual([copy.statusCode, answer.statusCode], [201, 201]);
  assert.equal(answer.json<Booking>().id, copy.json<Booking>().id);
});

test('if the look for the key fails, the answer is "busy" and never "sold out"', async (t) => {
  const { pools, buy, sellOut } = await setUp(t);
  await sellOut();
  await openFirst(pools.memory);
  const taken = await Promise.all([1, 2, 3].map(() => pools.memory.connect()));
  const waitedInVain = await buy();
  for (const client of taken) client.release();
  assert.deepEqual(error(waitedInVain), [503, 'busy']);
  t.mock.method(pools.memory, 'query', () => Promise.reject(new Error('the database is away')));
  assert.deepEqual(error(await buy()), [503, 'busy']);
});

test('"busy" from the look for the key keeps a place in line as it is, and renews a turn', async (t) => {
  const { pools, buy, come, sellOut } = await setUp(t, { perSecond: 5 });
  const [inTurn, inLine] = [randomUUID(), randomUUID()];
  const ticketOf = ({ headers }: LightMyRequestResponse) => String(headers['queue-ticket']);
  const turn = ticketOf(await come(inTurn, { from: 'B', to: 'C', passengerName: 'Meera', waitlist: true }));
  await sellOut();
  const line = await Promise.all(Array.from({ length: 20 }, () => buy(undefined, { from: 'B', to: 'C', waitlist: true })));
  assert.ok(line.some(({ statusCode }) => statusCode === 202));
  const place = ticketOf(await buy(inLine, { waitlist: true }));
  t.mock.method(pools.memory, 'query', () => Promise.reject(new Error('the database is away')));
  const answers = [await buy(inTurn, {}, turn), await buy(inLine, {}, place), await buy(undefined, {}, place)]; // The last ticket is of somebody else.
  for (const answer of answers) assert.deepEqual(error(answer), [503, 'busy']);
  assert.match(ticketOf(answers[0] ?? assert.fail()), /^r\d+\./);
  assert.deepEqual(answers.slice(1).map(({ headers }) => headers['queue-ticket']), [place, undefined]);
});

test('whoever wants to wait gets a place in line, and not an answer from memory', async (t) => {
  const { come, sellOut } = await setUp(t);
  await sellOut();
  const answer = await come(undefined, { waitlist: true });
  assert.deepEqual([answer.statusCode, answer.json<Booking>().status], [201, 'waiting']);
});

test('people who leave the line because it is sold out hold up nobody behind them', { timeout: 30_000 }, async (t) => {
  const { train, buy } = await setUp(t, { berths: 1, perSecond: 5 });
  const quiet = await addTrain({ stations: ['A', 'B'], berths: 5 });
  const crowd = await Promise.all(Array.from({ length: 200 }, async () => { const key = randomUUID(); const answer = await buy(key, { train }); return { key, answer }; }));
  const inLine = crowd.filter(({ answer }) => answer.statusCode === 202);
  assert.ok(inLine.length >= 190);
  const key = randomUUID();
  const mine = (await buy(key, { train: quiet })).json<{ ahead: number; ticket: string }>();
  assert.ok(mine.ahead >= 190, 'at 5 a second, that would take more than half a minute');
  let left = 0;
  const started = performance.now();
  while (left < 185 && performance.now() - started < 15_000) {
    for (const person of inLine) {
      if (person.answer.statusCode !== 202) continue;
      person.answer = await buy(person.key, {}, person.answer.json<{ ticket: string }>().ticket);
      if (person.answer.statusCode === 409) left += 1;
    }
    await sleep(100);
  }
  assert.ok(left >= 185, `only ${left} have heard "sold out"`);
  let answer = await buy(key, { train: quiet }, mine.ticket);
  for (let i = 0; i < 30 && answer.statusCode === 202; i += 1) { await sleep(100); answer = await buy(key, { train: quiet }, mine.ticket); }
  assert.equal(answer.statusCode, 201);
});

test('a sale tells the memory when its search started, not when it ended', async (t) => {
  const { pools, train } = await setUp(t);
  const heard: number[] = [];
  const start = performance.now();
  const answer = await book(pools.sales, { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' }, randomUUID(), {
    tryOnce: async () => { await sleep(400); return 'sold_out'; }, foundNothing: (_journey, startedAt) => { heard.push(startedAt - start); },
  });
  assert.equal(answer, 'sold_out');
  assert.ok(heard.length === 1 && performance.now() - start - (heard[0] ?? 0) >= 390, String(heard));
});

test('the search of the memory says the same as a sale would, for many journeys at once', async (t) => {
  const stations = ['A', 'B', 'C', 'D', 'E'];
  const trains = await Promise.all([1, 2, 3].map((berths) => addTrain({ stations, berths })));
  const pool = createPool(DATABASE_URL, { max: 1 });
  t.after(() => pool.end());
  let seed = 7;
  const random = (below: number) => { seed = (seed * 48_271) % 2_147_483_647; return seed % below; };
  const { rows: runs } = await pool.query<{ id: number; train_number: string }>('SELECT id, train_number FROM runs WHERE train_number = ANY ($1)', [trains]);
  const places: Place[] = runs.flatMap(({ id, train_number: train }) => ['SL', '3A'].flatMap((kind) => // Nobody can travel in 3A, because these trains have no such berths.
    [0, 1, 2, 3].flatMap((fromStop) => [1, 2, 3, 4].filter((toStop) => toStop > fromStop).map((toStop) => ({ runId: id, train, class: kind, fromStop, toStop })))));
  const sell = async (place: Place, keep: boolean) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const answer = await tryToBook(client, place, { train: place.train, date: DATE, class: place.class, from: '', to: '', passengerName: 'Asha' }, randomUUID(), 'random', 300);
      await client.query(keep ? 'COMMIT' : 'ROLLBACK');
      return answer;
    } finally { client.release(); }
  };
  const seen = new Set<boolean>();
  for (let round = 0; round < 6; round += 1) {
    const soldOut = (await Promise.all(runs.map(({ id }) => findSoldOut(pool, places.filter(({ runId }) => runId === id))))).flat();
    assert.equal(soldOut.length, places.length);
    for (const [i, place] of places.entries()) {
      assert.equal(soldOut[i], await sell(place, false) === 'sold_out', JSON.stringify(place));
      if (place.class === 'SL') seen.add(soldOut[i] === true);
    }
    for (let i = 0; i < 3; i += 1) await sell(places[random(places.length)] ?? PLACE, true);
  }
  assert.equal(seen.size, 2, 'the test must have seen both answers');
});
