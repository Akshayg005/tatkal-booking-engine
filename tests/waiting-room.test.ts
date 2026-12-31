// The waiting room (0022), tried alone with a clock of its own: who gets in, in which order, and what a ticket is worth.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Busy } from '../src/db.ts';
import { signMessage } from '../src/payment-signature.ts';
import { WaitingRoom, type Answer, type Numbers } from '../src/waiting-room.ts';

const PER_SECOND = 10;
const SECRET = 'only-for-the-tests';

/** A room with a clock that only the test moves, and a store that only the test can break. */
async function open(store: Numbers = { door: 0, given: 0, reserved: 0, openSeconds: 0 }, { secret = SECRET, away = false, random = (): number => 0.5 } = {}) {
  let now = 1_800_000_000_000;
  const state = { away, busy: false, saves: 0 };
  const answer = <T>(value: () => T) => state.away ? Promise.reject(new Error('the database is away')) : Promise.resolve(value());
  const room = new WaitingRoom({
    perSecond: PER_SECOND, secret, isBusy: () => state.busy, now: () => now, random,
    load: () => answer(() => ({ ...store })),
    save: (numbers) => answer(() => { state.saves += 1; Object.assign(store, numbers); }),
  });
  await room.tick();
  const pass = async (seconds: number) => { for (let i = 0; i < Math.round(seconds * 10); i += 1) { now += 100; await room.tick(); } };
  return { room, store, state, pass, moveClock: (milliseconds: number) => { now += milliseconds; } };
}

interface Person { key: string; ticket?: string }
const person = (): Person => ({ key: randomUUID() });
/** Asks as a client does: with the key, and with the latest ticket. Lets the room save its numbers meanwhile. */
async function ask(room: WaitingRoom, who: Person): Promise<Answer> {
  const answer = await room.ask(who.key, who.ticket);
  who.ticket = answer.ticket;
  await settle();
  return answer;
}
async function join(room: WaitingRoom, people: number): Promise<Person[]> {
  const crowd = Array.from({ length: people }, person);
  for (const who of crowd) await ask(room, who);
  return crowd;
}
const nth = (crowd: Person[], number: number): Person => crowd[number] ?? assert.fail(`nobody has number ${number}`);

test('when nobody waits, everybody walks straight in', async () => {
  const { room, pass } = await open();
  for (let i = 0; i < 50; i += 1) {
    await pass(1);
    assert.equal((await ask(room, person())).turn, true);
  }
});

test('a crowd is let in at the fixed speed, first come, first served, and asking more often does not help', async () => {
  const { room, pass } = await open();
  await pass(60); // A quiet minute must not add up to a large group that may walk in at once.
  const crowd = Array.from({ length: 100 }, person);
  const order: number[] = [];
  for (const [i, who] of crowd.entries()) if ((await ask(room, who)).turn) order.push(i);
  assert.equal(order.length, 1, 'only a tenth of a second\'s worth of people may walk straight in');
  for (let tenth = 1; tenth <= 110; tenth += 1) {
    await pass(0.1);
    // Number 99 asks all the time, and the others from the back to the front.
    if (!order.includes(99)) for (let i = 0; i < 20; i += 1) if (!order.includes(99) && (await ask(room, nth(crowd, 99))).turn) order.push(99);
    for (const [i, who] of [...crowd.entries()].reverse()) if (!order.includes(i) && (await ask(room, who)).turn) order.push(i);
    assert.ok(order.length <= 1 + tenth * PER_SECOND / 10, `${order.length} people are in after ${tenth} tenths of a second`);
  }
  assert.deepEqual(order, crowd.map((_, i) => i));
});

test('those who wait hear how many are ahead, and when to ask again', async () => {
  const { room, pass } = await open();
  await pass(1);
  const crowd = await join(room, 501); // The first one is in.
  for (const [number, ahead, seconds] of [[1, 0, 1], [101, 100, 11], [500, 499, 30]] as const) {
    const answer = await ask(room, nth(crowd, number));
    assert.ok(!answer.turn);
    assert.deepEqual([answer.ahead, answer.askAgainInSeconds], [ahead, seconds]); // The time until their turn, or a random pause if that is shorter. In the middle, that is 30 seconds.
  }
});

test('a ticket that is made up, changed, of another key or of another secret counts as none, and is no error', async () => {
  const { room } = await open();
  const crowd = await join(room, 50);
  const mine = nth(crowd, 40);
  const ticket = mine.ticket ?? '';
  const seconds = Math.floor(1_800_000_000_000 / 1_000);
  const wrong = {
    'of somebody else': nth(crowd, 5).ticket, 'a smaller number': ticket.replace(/^\d+/, '2'), 'a later time': ticket.replace(/t=\d+/, `t=${seconds + 60}`), empty: '', nonsense: 'x'.repeat(200),
    'another secret': `2.${signMessage('queue', 'another-secret-of-somebody', `2.${mine.key}`, seconds)}`,
    'signed for something else': `2.${signMessage('payment', SECRET, `2.${mine.key}`, seconds)}`,
    'no number': `x.${signMessage('queue', SECRET, `x.${mine.key}`, seconds)}`,
  };
  const { door } = room.numbers();
  let last = 50 - door;
  for (const [name, given] of Object.entries(wrong)) {
    const answer = await ask(room, { key: mine.key, ticket: given });
    assert.ok(!answer.turn && answer.ahead === last, `${name}: ${JSON.stringify(answer)}, but the line has ${last} people`);
    last += 1;
  }
  const real = await ask(room, mine);
  assert.ok(!real.turn && real.ahead === 40 - door, 'the real ticket must still be good');
});

/** A line of this length, of which this server knows only the numbers. */
const longLine = (people: number): Numbers => ({ door: 0, given: people, reserved: people, openSeconds: 0 });
const ticketOf = (number: number, key: string) => `${number}.${signMessage('queue', SECRET, `${number}.${key}`, 1_800_000_000)}`;
const pauseOf = (answer: Answer) => answer.turn ? assert.fail('nobody may get in here') : answer.askAgainInSeconds;

test('people who came together do not come back together, and whoever is near the front comes when their turn is due', async () => {
  let dice = 0;
  const { room, pass } = await open(longLine(5_000), { random: () => dice });
  await pass(0.1);
  const back = new Map<number, number>();
  for (let i = 0; i < 3_000; i += 1) {
    dice = i / 3_000;
    const pause = pauseOf(await ask(room, person()));
    back.set(pause, (back.get(pause) ?? 0) + 1);
  }
  assert.deepEqual([Math.min(...back.keys()), Math.max(...back.keys())], [15, 45]);
  assert.ok(Math.max(...back.values()) <= 110, `${Math.max(...back.values())} of 3,000 people come back in the same second`);
  for (dice of [0, 0.5, 0.999]) {
    const key = randomUUID();
    assert.equal(pauseOf(await room.ask(key, ticketOf(100, key))), 10, 'their turn comes after 10 seconds, whatever the dice say');
  }
});

test('the longest pause grows with the line, from 45 seconds up to 60', async () => {
  for (const [people, least, most] of [[1_000, 15, 45], [30_000, 15, 45], [36_000, 18, 54], [40_000, 20, 60], [500_000, 20, 60]] as const) {
    let dice = 0;
    const { room, pass } = await open(longLine(people), { random: () => dice });
    await pass(0.1);
    const shortest = pauseOf(await ask(room, person()));
    dice = 0.9999;
    assert.deepEqual([shortest, pauseOf(await ask(room, person()))], [least, most], `${people} people in line`);
  }
});

test('numbers that nobody has do not make the pause longer', async () => {
  const afterCrash = await open({ ...longLine(1_000), reserved: 500_000 }, { random: () => 0.9999 });
  await afterCrash.pass(0.1);
  assert.equal(pauseOf(await ask(afterCrash.room, person())), 45, 'a reserve that hardly anybody got');
  const { room, pass } = await open(longLine(40_000), { random: () => 0.9999 });
  for (let number = 20_001; number <= 30_000; number += 1) { const key = String(number); room.leave(key, ticketOf(number, key)); }
  await pass(0.1);
  assert.equal(pauseOf(await ask(room, person())), 45, 'people who have left');
});

test('nobody loses a turn by coming back when they were told to, even if everybody in front leaves at once', async () => {
  const { room, pass } = await open(longLine(40_000), { random: () => 0.9999 });
  await pass(0.1);
  const last = person();
  const pause = pauseOf(await ask(room, last));
  assert.equal(pause, 60);
  for (let number = 1; number <= 40_000; number += 1) { const key = String(number); room.leave(key, ticketOf(number, key)); }
  await join(room, 2_000); // Others come, so the door goes on.
  await pass(1);
  assert.ok(room.numbers().door > 40_000, 'their turn has come long before they were told to be back');
  await pass(pause - 1 + 28); // Even with 28 seconds more for a slow phone.
  assert.equal((await ask(room, last)).turn, true);
});

test('a turn is good for a minute and a half after it has come, also for a repeat, and then a new number is needed', async () => {
  const { room, pass } = await open();
  const crowd = await join(room, 1_000); // The last turn comes after 100 seconds.
  await pass(91);
  assert.equal((await ask(room, nth(crowd, 15))).turn, true);
  assert.equal((await ask(room, nth(crowd, 15))).turn, true, 'a repeat after a lost answer goes straight in again');
  await pass(3);
  const { door, given } = room.numbers();
  const late = await ask(room, nth(crowd, 15)); // The turn came after about 2 seconds.
  assert.ok(!late.turn && late.ahead === given - door, 'a turn that is over must not count any more');
});

test('the time starts when the turn comes, not when the number was given out', async () => {
  const { room, pass } = await open();
  const crowd = await join(room, 1_800);
  await pass(151);
  assert.equal((await ask(room, nth(crowd, 1_450))).turn, true);
});

test('SEC-049: while the sales are busy, the door goes on at a tenth of its speed, and a turn lasts for that much longer', async () => {
  const { room, state, pass } = await open();
  const crowd = await join(room, 1_000);
  await pass(2);
  const { door } = room.numbers();
  state.busy = true;
  await pass(300);
  const slow = room.numbers().door;
  assert.ok(Math.abs(slow - door - 30 * PER_SECOND) <= 1, `the door went from ${door} to ${slow} in 300 seconds`);
  const newcomer = await ask(room, person());
  assert.ok(!newcomer.turn && newcomer.ahead === 1_000 - slow, 'somebody new gets a place in line, also now');
  assert.equal((await ask(room, nth(crowd, 10))).turn, true, 'only 32 of the 90 seconds have counted');
  await pass(620);
  assert.equal((await ask(room, nth(crowd, 10))).turn, false, 'the turn does not stay open for as long as the sales are busy');
  const before = room.numbers().door;
  state.busy = false;
  await pass(1);
  assert.ok(Math.abs(room.numbers().door - before - PER_SECOND) <= 1, 'the slow time must not add up to a large group');
});

test('while the sales are busy, the door does not jump over the numbers from the last second before a crash', async () => {
  const { room, state, pass } = await open({ door: 5, given: 10, reserved: 100, openSeconds: 0 });
  await join(room, 50);
  state.busy = true;
  await pass(10);
  assert.ok(room.numbers().door > 10 && room.numbers().door <= 20, `the door is at ${room.numbers().door}`);
  state.busy = false;
  await pass(0.1);
  assert.ok(room.numbers().door >= 100);
});

test('while the sales are busy, nobody walks straight in, although nobody waits', async () => {
  const { room, state, pass } = await open();
  await pass(5);
  state.busy = true;
  assert.equal((await ask(room, person())).turn, false);
});

test('while the numbers cannot be saved, nobody walks straight in either', async () => {
  const { room, state, pass } = await open();
  await pass(5);
  state.away = true;
  assert.equal((await ask(room, person())).turn, true, 'nobody has noticed yet');
  await pass(1.1);
  assert.equal((await ask(room, person())).turn, false);
});

test('sales that are always busy do not keep a turn open for ever', async () => {
  const { room, state, pass, moveClock } = await open();
  const crowd = await join(room, 100);
  await pass(2);
  state.busy = true;
  moveClock(3_590_000);
  assert.equal((await ask(room, nth(crowd, 10))).turn, true);
  moveClock(20_000);
  assert.equal((await ask(room, nth(crowd, 10))).turn, false, 'the ticket is more than an hour old');
});

test('a program that was stuck for long does not let everybody in at once afterwards', async () => {
  const { room, pass, moveClock } = await open();
  await join(room, 1_000);
  const { door } = room.numbers();
  moveClock(60_000);
  await room.tick();
  assert.ok(room.numbers().door <= door + PER_SECOND, `the door went from ${door} to ${room.numbers().door}`);
  moveClock(-60_000); // A clock that is set back must neither move the door back nor stop it.
  const after = room.numbers().door;
  await room.tick();
  assert.ok(room.numbers().door >= after);
  await pass(1);
  assert.ok(room.numbers().door >= after + PER_SECOND);
});

test('if the database is away, the door stops within two seconds, people keep their places, and it goes on by itself', async () => {
  const { room, state, pass } = await open();
  const crowd = await join(room, 200);
  await pass(2);
  state.away = true;
  await pass(2);
  const { door } = room.numbers();
  await pass(100);
  assert.equal(room.numbers().door, door);
  assert.equal((await ask(room, nth(crowd, 199))).turn, false);
  state.away = false;
  await pass(3);
  assert.ok(room.numbers().door > door);
  assert.equal((await ask(room, nth(crowd, door - 1))).turn, true);
});

test('a server that starts without a database gives out no number until it has read the saved ones', async () => {
  const before = await open();
  const crowd = await join(before.room, 80);
  await before.pass(2);
  const after = await open(before.store, { away: true });
  await assert.rejects(after.room.ask(randomUUID(), undefined), Busy);
  await assert.rejects(after.room.ask(nth(crowd, 60).key, nth(crowd, 60).ticket), Busy);
  await after.pass(5);
  await assert.rejects(after.room.ask(randomUUID(), undefined), Busy);
  after.state.away = false;
  await after.pass(1);
  const old = await ask(after.room, nth(crowd, 60));
  const newcomer = await ask(after.room, person());
  assert.ok(!old.turn && old.ahead < 50, 'the old ticket must still be good');
  assert.ok(!newcomer.turn && newcomer.ahead > old.ahead + 15, 'somebody new must be behind the old line');
});

test('after a crash, tickets keep their order, and no number is given out twice', async () => {
  const before = await open();
  const crowd = await join(before.room, 80);
  await before.pass(2);
  const late = nth(await join(before.room, 3), 2); // Joins after the last regular save.
  const { given } = before.room.numbers();

  const after = await open(before.store); // Only what was saved is left.
  assert.ok(after.room.numbers().given >= given, 'a number would be given out twice');
  const newcomer = person();
  await ask(after.room, newcomer);
  const waiting = [nth(crowd, 60), late, newcomer];
  const cameAfter = waiting.map(() => Infinity); // Tenths of a second.
  for (let tenth = 0; tenth < 600; tenth += 1) {
    await after.pass(0.1);
    for (const [i, who] of [...waiting.entries()].reverse()) if (cameAfter[i] === Infinity && (await ask(after.room, who)).turn) cameAfter[i] = tenth;
  }
  const [early = NaN, afterThem = NaN, last = NaN] = cameAfter;
  assert.ok(early < afterThem && afterThem <= last && last < 600, cameAfter.join(', '));
});

test('after a restart, the first buyer does not wait for numbers that nobody has, not even for a moment', async () => {
  const { room } = await open({ door: 300, given: 300, reserved: 900, openSeconds: 0 });
  assert.equal((await ask(room, person())).turn, true);
});

test('after a crash, numbers that nobody has do not count as people', async () => {
  const { room, pass } = await open({ door: 300, given: 350, reserved: 900, openSeconds: 0 });
  const [first, second] = [person(), person()];
  const { key } = person(); // Came in the last second before the crash, and gives the number up: the door jumps over it anyway.
  room.leave(key, `500.${signMessage('queue', SECRET, `500.${key}`, 1_800_000_000)}`);
  const answer = await ask(room, first);
  assert.ok(!answer.turn);
  assert.deepEqual([answer.ahead, answer.askAgainInSeconds], [50, 6]);
  const next = await ask(room, second);
  assert.ok(!next.turn && next.ahead === 51);
  await pass(4);
  const later = await ask(room, first);
  assert.ok(!later.turn && later.ahead === 9, JSON.stringify(later));
  await pass(1.3);
  assert.equal((await ask(room, first)).turn, true);
});

test('the reserve shrinks again when nobody waits, but not while somebody does', async () => {
  const { room, store, pass } = await open();
  await Promise.all(Array.from({ length: 300 }, () => room.ask(randomUUID(), undefined)));
  await pass(20);
  const { given, reserved } = room.numbers();
  assert.ok(reserved > given + 4 * PER_SECOND, 'this test needs a large reserve');
  assert.equal(given, 300, 'nobody may stand in line behind numbers that nobody has');
  await pass(15);
  const { door, given: last } = room.numbers();
  assert.ok(door === last && last <= reserved && store.reserved - last <= PER_SECOND, JSON.stringify(room.numbers()));
  assert.deepEqual([store.door, store.given], [door, last]);
  assert.equal((await ask(room, person())).turn, true);
});

test('people who come in the very same moment all get a place, in their order', async () => {
  const { room } = await open();
  const answers = await Promise.all(Array.from({ length: 2_000 }, () => room.ask(randomUUID(), undefined)));
  assert.deepEqual(answers.map((answer) => (answer.turn ? 0 : answer.ahead + 1)), answers.map((_, i) => i));
});

test('SEC-046: a ticket with a number that was never given out counts as none, however well it is signed', async () => {
  const { room, store, pass } = await open();
  await join(room, 20);
  await pass(1);
  for (const number of [room.numbers().given + 1, 999_999_999_999_999]) {
    const who = person();
    const { door, given } = room.numbers();
    const answer = await ask(room, { ...who, ticket: `${number}.${signMessage('queue', SECRET, `${number}.${who.key}`, 1_800_000_000)}` });
    assert.ok(!answer.turn && answer.ahead === given - door, JSON.stringify(answer)); // The end of the line, as for everybody new.
    assert.equal(room.numbers().given, given + 1);
  }
  await pass(5);
  assert.ok(store.reserved < 200);
  assert.equal((await ask(room, person())).turn, true);
});

test('whoever keeps hearing "busy" keeps their turn, but not for longer than an hour, and nobody gets a turn that way', async () => {
  const { room, pass } = await open();
  const crowd = await join(room, 45_000); // Enough for the door to move on for more than an hour.
  await pass(3);
  const [unlucky, silent, waiting] = [nth(crowd, 10), nth(crowd, 11), nth(crowd, 44_000)];
  assert.equal(room.renew(waiting.key, waiting.ticket ?? ''), waiting.ticket, 'their turn has not come');
  for (let half = 0; half < 6; half += 1) {
    await pass(30);
    assert.equal((await ask(room, unlucky)).turn, true, `lost after ${half * 30 + 33} seconds`);
    unlucky.ticket = room.renew(unlucky.key, unlucky.ticket ?? '');
  }
  assert.equal((await ask(room, silent)).turn, false);
  let minutes = 3;
  for (; minutes < 70 && (await ask(room, unlucky)).turn; minutes += 0.5) {
    unlucky.ticket = room.renew(unlucky.key, unlucky.ticket ?? '');
    await pass(30);
  }
  assert.ok(minutes > 58 && minutes < 61, `the turn ended after ${minutes} minutes`);
});

for (const people of [1, 100]) {
  test(`${people} people who keep hearing "busy" while nobody new comes keep their turn, although the door has nobody to let in`, async () => {
    const { room, state, pass } = await open();
    await pass(70); // A quiet minute, in which the door has not moved either.
    const crowd = await join(room, people);
    if (people > 1) await pass(people / PER_SECOND + 1); // One alone walks straight in, and hears "busy" before the door is saved.
    const before = { ...room.numbers(), saves: state.saves };
    for (let second = 0; second < 150; second += 1) {
      for (const who of crowd) {
        const { ticket } = await room.ask(who.key, who.ticket);
        assert.equal(ticket, who.ticket, `somebody lost their turn after ${second} seconds`);
        who.ticket = room.renew(who.key, ticket);
      }
      await pass(1);
    }
    const silent = nth(crowd, 0);
    const late = await join(room, 1); // Nobody waits, so whoever comes now walks straight in.
    assert.ok(late[0]?.ticket !== undefined && (await ask(room, nth(late, 0))).turn);
    if (people === 1) assert.equal(room.numbers().given, before.given + 1, 'renewed turns use up no numbers');
    assert.ok(state.saves - before.saves <= 155, `${state.saves - before.saves} saves in 150 seconds`);
    await pass(3);
    const { saves } = state;
    await pass(70);
    assert.equal(state.saves, saves, 'once nobody hears "busy" any more, there is nothing to save');
    await join(room, 5);
    await pass(92);
    assert.notEqual((await room.ask(silent.key, silent.ticket)).ticket, silent.ticket, 'whoever stops asking loses the turn');
  });
}

test('a turn renewed with "busy" lasts for 90 open seconds, whatever the pause between two questions is', async () => {
  for (const pause of [1, 29.5, 31, 59.5, 61, 88, 89.5]) {
    const { room, pass } = await open();
    await pass(70);
    const [who = person()] = await join(room, 1);
    for (let time = 1; time <= 5; time += 1) {
      const renewed = room.renew(who.key, who.ticket ?? '');
      await pass(pause);
      const answer = await room.ask(who.key, renewed);
      assert.deepEqual([answer.turn, answer.ticket], [true, renewed], `"busy" number ${time}, then a pause of ${pause} seconds`);
      who.ticket = renewed;
    }
    await pass(92 - pause);
    assert.notEqual((await room.ask(who.key, who.ticket)).ticket, who.ticket, 'it must end after its time');
  }
});

test('seconds in which the sales are busy count for a tenth for a renewed turn too, but the hour goes on as ever', async () => {
  const { room, state, pass, moveClock } = await open();
  const [who = person()] = await join(room, 1);
  const renewed = room.renew(who.key, who.ticket ?? '');
  state.busy = true;
  await pass(300);
  assert.equal((await room.ask(who.key, renewed)).turn, true);
  moveClock(3_310_000);
  assert.equal((await room.ask(who.key, renewed)).turn, false);
});

test('a turn renewed with "busy" outlives two crashes, also right after a jump over numbers that nobody has, and lasts hardly longer through that', async () => {
  const first = await open({ door: 300, given: 354, reserved: 900, openSeconds: 5_000 }); // A crash has just left 546 numbers that nobody has.
  const old = person();
  old.ticket = `345.${signMessage('queue', SECRET, `345.${old.key}`, 1_800_000_000)}`;
  while (first.room.numbers().door < 900) await first.pass(0.1);
  assert.ok(first.store.door <= 354, 'this test needs a door that has jumped since the last save');
  const fresh = person();
  while (!(await ask(first.room, fresh)).turn) await first.pass(0.1); // Walks in just after the jump.
  const unlucky = [old, fresh];
  let server = first;
  for (let crash = 1; crash <= 2; crash += 1) {
    for (const who of unlucky) who.ticket = server.room.renew(who.key, who.ticket ?? '');
    server = await open({ ...server.store });
    assert.ok(server.room.numbers().openSeconds >= 5_000, 'the count must go on where it was, or a turn would last for ever');
    for (const who of unlucky) assert.equal((await server.room.ask(who.key, who.ticket)).ticket, who.ticket, `crash ${crash}`);
  }
  await server.pass(88);
  for (const who of unlucky) assert.equal((await server.room.ask(who.key, who.ticket)).turn, true);
  await server.pass(5);
  for (const who of unlucky) assert.notEqual((await server.room.ask(who.key, who.ticket)).ticket, who.ticket);
});

test('the count of open seconds is saved within about a second of a renewal', async () => {
  const { room, store, pass } = await open();
  await pass(100); // Nothing to save meanwhile.
  const [who = person()] = await join(room, 1);
  await pass(20);
  room.renew(who.key, who.ticket ?? '');
  const renewedAt = room.numbers().openSeconds;
  assert.ok(renewedAt >= 119 && store.openSeconds < renewedAt, 'this test needs a saved count that is behind');
  await pass(1.1);
  assert.ok(store.openSeconds >= renewedAt, `${store.openSeconds} is saved, but a turn was renewed at ${renewedAt}`);
});

test('a renewed turn is no place in line and cannot empty a number, a number is no renewed turn, and an emptied number cannot be renewed', async () => {
  const { room, pass } = await open();
  const crowd = await join(room, 100);
  await pass(3);
  const [inside, waiting] = [nth(crowd, 5), nth(crowd, 60)];
  const renewed = room.renew(inside.key, inside.ticket ?? '');
  assert.match(renewed, /^r3\./);
  const { door, given } = room.numbers();
  for (const [name, key, ticket] of [
    ['a renewed turn used as a number', inside.key, renewed.slice(1)], ['a number used as a renewed turn', waiting.key, `r${waiting.ticket ?? ''}`], ['of somebody else', waiting.key, renewed],
    ['another second', inside.key, renewed.replace(/^r\d+/, 'r4')], ['signed as a number', inside.key, `r3.${signMessage('queue', SECRET, `3.${inside.key}`, 1_800_000_000)}`],
  ] as const) {
    room.leave(key, ticket);
    assert.equal(room.knows(key, ticket), false, name);
    assert.equal(room.renew(key, ticket), ticket, name);
  }
  room.leave(inside.key, renewed);
  assert.equal((await room.ask(inside.key, renewed)).turn, true);
  const last = await ask(room, nth(crowd, 99));
  assert.ok(!last.turn && last.ahead === given - door - 1, 'nobody has left the line');

  room.leave(waiting.key, waiting.ticket);
  await pass(6);
  assert.ok(room.numbers().door > 61);
  assert.equal(room.renew(waiting.key, waiting.ticket ?? ''), waiting.ticket);
  assert.equal((await room.ask(waiting.key, waiting.ticket)).turn, false);
});

test('people who keep renewing their turns let nobody else in faster or slower', async () => {
  const { room, pass } = await open();
  const crowd = await join(room, 900);
  await pass(5);
  const unlucky = crowd.slice(0, 40);
  for (let second = 0; second < 80; second += 1) {
    const { door, given } = room.numbers();
    for (const who of unlucky) {
      assert.equal((await ask(room, who)).turn, true);
      who.ticket = room.renew(who.key, who.ticket ?? '');
    }
    await pass(1);
    assert.deepEqual([room.numbers().door, room.numbers().given], [door + PER_SECOND, given]);
  }
});

test('no number is given out that is not saved as taken yet, and who gets none hears "busy"', async () => {
  const { room, store, state } = await open();
  state.away = true;
  let refused = 0;
  for (let i = 0; i < 200; i += 1) {
    try { await ask(room, person()); } catch (error) { assert.ok(error instanceof Busy); refused += 1; }
    assert.ok(room.numbers().given <= store.reserved, `number ${room.numbers().given} is out, but only ${store.reserved} are saved as taken`);
  }
  assert.ok(refused > 100, 'the reserve must run out in this test');
});

test('a crowd does not have to wait for the reserve, and a quiet server does not write all the time', async () => {
  const { room, state, pass } = await open();
  await pass(1);
  const saves = state.saves;
  await pass(60);
  assert.equal(state.saves, saves, 'nothing changed, so there is nothing to save');
  await join(room, 5_000); // Fails with "busy" if a save comes too late.
  assert.ok(state.saves - saves < 200, `${state.saves - saves} saves for 5,000 people`);
});

test('the door does not spend time on numbers that have become empty, and they do not count as people', async () => {
  const { room, pass } = await open();
  await pass(1);
  const crowd = await join(room, 1_001); // The first one is in.
  for (const who of crowd.slice(1, 996)) room.leave(who.key, who.ticket);
  const answer = await ask(room, nth(crowd, 1_000));
  assert.ok(!answer.turn);
  assert.deepEqual([answer.ahead, answer.askAgainInSeconds], [4, 1]);
  await pass(0.4);
  assert.equal((await ask(room, nth(crowd, 1_000))).turn, false, 'four people are really in front');
  await pass(0.2);
  assert.equal((await ask(room, nth(crowd, 1_000))).turn, true);
  await pass(2);
  assert.equal((await ask(room, person())).turn, true, 'nobody waits any more');
});

test('nobody gets in faster by emptying numbers: each of them is worth nothing afterwards, also when the door has passed it', async () => {
  const { room, pass } = await open();
  const crowd = await join(room, 500);
  const { door } = room.numbers();
  for (const who of crowd) room.leave(who.key, who.ticket);
  await pass(0.1);
  assert.equal(room.numbers().door, room.numbers().given, 'the door has walked past all of them at once');
  const before = room.numbers().door;
  for (const who of crowd.slice(door, door + 100)) {
    const old = who.ticket;
    await ask(room, who);
    assert.notEqual(who.ticket, old, 'an emptied number must not be a turn');
  }
  assert.ok(room.numbers().door - before <= 1, 'at most one of them may walk straight in, as anybody new could');
  await pass(30); // Within the time in which a turn would still be open.
  const early = nth(crowd, door + 200);
  const old = early.ticket;
  await ask(room, early);
  assert.notEqual(early.ticket, old);
});

test('only the owner of a ticket can empty its number, and only while it is in line', async () => {
  const { room, pass } = await open();
  const crowd = await join(room, 100);
  await pass(1);
  const [inside, waiting, thief] = [nth(crowd, 5), nth(crowd, 50), nth(crowd, 90)];
  room.leave(thief.key, waiting.ticket);
  room.leave(thief.key, waiting.ticket?.replace(/^\d+/, '52'));
  room.leave(thief.key, undefined);
  room.leave(inside.key, inside.ticket); // Their turn has come, and stays open for its time.
  assert.equal((await ask(room, inside)).turn, true);
  const { door } = room.numbers();
  const answer = await ask(room, waiting);
  assert.ok(!answer.turn && answer.ahead === 50 - door);
});

test('a number emptied at the moment when its owner walks in: everybody else gets in at the same time as without them', async () => {
  // Two requests with one ticket: one hears "sold out" and empties the number, the other one asks for the turn. In every order, just before and just after the turn comes.
  for (const order of ['leave first', 'ask first', 'leave twice']) {
    for (let tenths = 0; tenths <= 12; tenths += 1) {
      const { room, pass } = await open();
      const crowd = await join(room, 30);
      await pass(tenths / 10);
      const owner = nth(crowd, 6);
      const copy = { ...owner };
      const { door } = room.numbers();
      if (order !== 'ask first') room.leave(owner.key, owner.ticket);
      if (order === 'leave twice') room.leave(owner.key, owner.ticket);
      const { turn } = await ask(room, copy);
      if (order === 'ask first') room.leave(owner.key, owner.ticket);
      assert.equal(turn, door >= 7, `${order}, ${tenths}`);
      for (const [number, who] of crowd.entries()) {
        if (number === 6) continue;
        const { turn: isIn } = await ask(room, who);
        assert.equal(isIn, number + 1 <= door, `${order}, ${tenths}: number ${number + 1}, door ${door}`);
      }
      await pass(1);
      const now = room.numbers().door;
      const skipped = door < 7 && now >= 7 ? 1 : 0;
      assert.equal(now - door - skipped, PER_SECOND, `${order}, ${tenths}: the door must let in its usual number of people`);
    }
  }
});

test('emptied numbers in a random crowd: the others get in in their order, none is left out, and never more than the door allows', async () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    let s = seed * 7919;
    const random = () => { s = (s * 48_271) % 2_147_483_647; return s / 2_147_483_647; };
    const { room, pass } = await open();
    const crowd = await join(room, 300);
    const gone = new Set<number>();
    const cameIn: number[] = [1]; // Whoever came first walked straight in.
    for (let tenth = 1; tenth <= 330; tenth += 1) {
      for (let i = 0; i < 3; i += 1) {
        const number = 2 + Math.floor(random() * 299);
        if (!gone.has(number) && !cameIn.includes(number) && number > room.numbers().door) { gone.add(number); const { key, ticket } = nth(crowd, number - 1); room.leave(key, ticket); }
      }
      await pass(0.1);
      for (let number = 1; number <= 300; number += 1) {
        if (gone.has(number) || cameIn.includes(number) || number > room.numbers().door) continue;
        assert.equal((await ask(room, nth(crowd, number - 1))).turn, true);
        cameIn.push(number);
      }
      assert.ok(cameIn.length <= 1 + tenth, `seed ${seed}: ${cameIn.length} people are in after ${tenth} tenths of a second`);
    }
    assert.deepEqual(cameIn, Array.from({ length: 300 }, (_, i) => i + 1).filter((number) => !gone.has(number)), `seed ${seed}`);
  }
});

test('after a restart, numbers that were emptied before only cost time, and nobody loses their place', async () => {
  const before = await open();
  const crowd = await join(before.room, 100);
  for (const who of crowd.slice(20, 90)) before.room.leave(who.key, who.ticket);
  await before.pass(1.1); // Saves the numbers, and the door is not at the empty ones yet.
  const after = await open(before.store);
  const last = nth(crowd, 95);
  const waits = await ask(after.room, last);
  assert.ok(!waits.turn && waits.ahead > 80);
  await after.pass(10);
  assert.equal((await ask(after.room, last)).turn, true);
});

test('after a crash, a number from before can be emptied too, but a ticket renewed with "busy" cannot empty the number of somebody else', async () => {
  const before = await open();
  const crowd = await join(before.room, 100);
  await before.pass(1.05);
  const store = { ...before.store }; // What a crash leaves: the door is a little further than this.
  await before.pass(0.9);
  const { door } = before.room.numbers();
  assert.ok(door > store.door, 'the door must have moved since the last save');
  const unlucky = nth(crowd, 2);
  const renewed = before.room.renew(unlucky.key, unlucky.ticket ?? '');
  const others = crowd.slice(store.door, 20).map((who) => ({ ...who }));
  const after = await open(store);
  after.room.leave(unlucky.key, renewed);
  for (const who of crowd.slice(20, 90)) after.room.leave(who.key, who.ticket);
  await after.pass(2.5);
  for (const who of others) assert.equal((await after.room.ask(who.key, who.ticket)).ticket, who.ticket);
  const last = nth(crowd, 95);
  assert.ok((await ask(after.room, last)).turn || after.room.numbers().door >= 90, 'the door must have skipped the empty numbers');
});
