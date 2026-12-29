// Can the load tool be believed? It plays against servers whose delays we know (0021).
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { makePerson, play, type Crowd, type Plan } from '../bench/people.ts';
import { percentile, summarize } from '../bench/summary.ts';

const STATIONS = ['A', 'B', 'C', 'D'];
const crowd = (people: number, seconds: number, shape: Crowd['shape'] = 'steady'): Crowd => ({ people, seconds, shape, seed: 7, stations: STATIONS });
type Reply = (status: number, body: object) => void;

/** A server that does what "act" says with each request. "seen" has the path, the key and the time of each. */
async function openServer(t: TestContext, act: (reply: Reply, seen: { path: string; key: string }, request: http.IncomingMessage) => void) {
  const seen: { path: string; key: string }[] = [];
  const server = http.createServer((request, response) => {
    request.resume().once('end', () => {
      const one = { path: request.url ?? '', key: String(request.headers['idempotency-key']) };
      seen.push(one);
      act((status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)), one, request);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const start = (server: string, people: Crowd, more: Partial<Plan> = {}) => play({
  server, crowd: people, startAt: Date.now() + 200, part: 0, parts: 1, train: '10000', date: '2030-01-01', paymentSecret: 'only-for-this-test',
  patience: 5_000, timeout: 3_000, pause: 20, connections: 1_000, ...more,
});

test('the same seed gives the same people, however many programs share them, and another seed gives others', () => {
  const all = (seed: number) => Array.from({ length: 200 }, (_, number) => ({ ...makePerson({ ...crowd(200, 60, 'rush'), seed }, number), random: undefined }));
  assert.deepEqual(all(1), all(1));
  assert.notDeepEqual(all(1), all(2));
  assert.equal(new Set(all(1).map(({ key }) => key)).size, 200);
  for (const { key, from, to } of all(1)) {
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(STATIONS.indexOf(from) < STATIONS.indexOf(to));
  }
});

test('a third of a rush comes in the first sixth of the time, and the others evenly after that', () => {
  const people = crowd(30_000, 60, 'rush');
  const seconds = Array.from({ length: 30_000 }, (_, number) => makePerson(people, number).arrival / 1_000);
  const between = (from: number, to: number) => seconds.filter((second) => second >= from && second < to).length;
  assert.equal(between(0, 10), 10_000);
  assert.equal(between(10, 60), 20_000);
  for (let from = 10; from < 60; from += 10) assert.ok(Math.abs(between(from, from + 10) - 4_000) < 300, `${between(from, from + 10)} from second ${from}`);
});

test('a fixed delay of the server comes out as that delay', async (t) => {
  const { server } = await openServer(t, (reply) => { setTimeout(() => reply(409, { error: 'sold_out' }), 200); });
  const { sent, visits } = await start(server, crowd(300, 1));
  const took = sent.map((each) => each.took);
  t.diagnostic(`median ${percentile(took, 50)} ms, slowest ${percentile(took, 100)} ms`);
  assert.ok(percentile(took, 0) >= 199 && percentile(took, 50) < 400, `${percentile(took, 0)} to ${percentile(took, 50)} ms`); // About 215 on a quiet machine.
  assert.equal(visits.filter(({ ended }) => ended === 'sold out').length, 300);
});

test('a server that stops for a second is not left alone meanwhile, and everybody who came then has waited that long', async (t) => {
  let stopped = false;
  const waiting: (() => void)[] = [];
  const { server } = await openServer(t, (reply) => {
    const answer = () => reply(409, { error: 'sold_out' });
    if (stopped) waiting.push(answer);
    else answer();
  });
  setTimeout(() => { stopped = true; }, 700);
  setTimeout(() => { stopped = false; for (const answer of waiting) answer(); }, 1_700);
  const { sent } = await start(server, crowd(600, 2));
  // 300 people a second. Those from the stopped second waited for half a second on average. A tool that waits for answers would only have a few slow ones.
  const slow = sent.filter(({ took }) => took > 500).length;
  t.diagnostic(`${waiting.length} came while it stood still, ${slow} waited for more than half a second`);
  assert.ok(waiting.length > 200 && slow > waiting.length / 3, `${waiting.length}, ${slow}`);
  assert.ok(percentile(sent.map(({ took }) => took), 100) > 900);
});

test('what the tool could not send in time is counted, and makes the run worthless', async (t) => {
  const { server } = await openServer(t, (reply) => { setTimeout(() => reply(409, { error: 'sold_out' }), 200); });
  const tooFew = await start(server, crowd(50, 0.5), { connections: 2 }); // Two connections carry 10 requests a second, not 100.
  const few = summarize([tooFew], 1);
  assert.ok(percentile(tooFew.sent.map(({ took }) => took), 50) > 1_000); // The server took 200 ms, but these people waited for longer.
  assert.ok(few.lateShare > 0.5, String(few.lateShare));
  assert.equal(few.counts, false);
  const enough = summarize([await start(server, crowd(50, 0.5))], 1);
  assert.ok(enough.lateShare < 0.5, String(enough.lateShare)); // Nothing is late on a quiet machine.
  const lateBy = (late: number) => ({ what: 'hold' as const, at: 0, late, kind: '201', took: 300 });
  const oneIn = (requests: number) => summarize([{ asked: requests, sent: Array.from({ length: requests }, (_, each) => lateBy(each === 0 ? 51 : 50)), visits: [] }], 1);
  assert.deepEqual([oneIn(100).counts, oneIn(99).counts], [true, false]);
});

test('somebody without a clear answer sends the same key again, and every kind of answer is counted', async (t) => {
  const answers = [[503, 'busy'], [500, 'internal'], [409, 'just_sold'], [201, '']] as const;
  const times = new Map<string, number>();
  const { server, seen } = await openServer(t, (reply, { path, key }, request) => {
    if (path !== '/bookings') return reply(200, {});
    const before = times.get(key) ?? 0;
    times.set(key, before + 1);
    if (before === 0) return void request.socket.destroy(); // Hangs up.
    const [status, error] = answers[before - 1] ?? [500, ''];
    reply(status, status === 201 ? { id: 'the-booking', farePaise: 100 } : { error });
  });
  const report = await start(server, crowd(20, 0.5), { patience: 20_000 });
  const [{ asked, sent }, summary] = [report, summarize([report], 20)];
  const holds = Object.fromEntries(summary.kinds.filter(({ what }) => what === 'hold').map(({ kind, count }) => [kind, count]));
  assert.deepEqual(holds, { 'cut off': 20, '503 busy': 20, '500 internal': 20, '409 just_sold': 20, '201': 20 });
  assert.equal(summary.kinds.reduce((sum, { count }) => sum + count, 0), sent.length);
  assert.deepEqual([asked, sent.length], [seen.length, seen.length]); // Nothing was forgotten, on either side.
  assert.deepEqual([...times.values()], Array(20).fill(5)); // Each person used one key only.
  assert.deepEqual(summary.ended, { held: 20 });
  const paths = seen.map(({ path }) => path).filter((path) => path !== '/bookings');
  const fates = Array.from({ length: 20 }, (_, number) => makePerson(crowd(20, 0.5), number).then);
  assert.deepEqual(paths.sort(), fates.filter((then) => then !== 'leave').map((then) => then === 'pay' ? '/payments/messages' : '/bookings/the-booking/cancel').sort());
});

test('it ends by itself when the server says nothing, or is not there, and says who got no final answer', async (t) => {
  const { server } = await openServer(t, () => undefined);
  const silent = await start(server, crowd(10, 0.1), { timeout: 300, patience: 2_000 });
  assert.deepEqual([...new Set(silent.sent.map(({ kind }) => kind))], ['timeout']);
  const gone = await start('http://127.0.0.1:1', crowd(10, 0.1), { patience: 2_000 });
  assert.deepEqual([...new Set(gone.sent.map(({ kind }) => kind))], ['refused']);
  assert.deepEqual(summarize([silent, gone], 1).ended, { 'no final answer': 20 });
});
