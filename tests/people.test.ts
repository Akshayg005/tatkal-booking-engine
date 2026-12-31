// Can the load tool be believed? It plays against servers whose delays we know (0021).
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { Worker } from 'node:worker_threads';
import { makePerson, play, type Crowd, type Plan } from '../bench/people.ts';
import { percentile, summarize, timesOf } from '../bench/summary.ts';

const STATIONS = ['A', 'B', 'C', 'D'];
const crowd = (people: number, seconds: number, shape: Crowd['shape'] = 'steady'): Crowd => ({ people, seconds, shape, seed: 7, stations: STATIONS });
type Reply = (status: number, body: object, headers?: Record<string, string>) => void;
interface Seen { path: string; key: string; body: string; ticket: unknown }

/** A server that does what "act" says with each request. "seen" has the path, the key and the text of each. */
async function openServer(t: TestContext, act: (reply: Reply, seen: Seen, request: http.IncomingMessage) => void) {
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (chunk: string) => { body += chunk; }).once('end', () => {
      const one = { path: request.url ?? '', key: String(request.headers['idempotency-key']), body, ticket: request.headers['queue-ticket'] };
      seen.push(one);
      act((status, body, headers) => response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body)), one, request);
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

test('some people want to wait for a berth, and are the same people otherwise', () => {
  const all = (waiting?: number) => Array.from({ length: 2_000 }, (_, number) => makePerson({ ...crowd(2_000, 60), ...(waiting !== undefined && { waiting }) }, number));
  assert.equal(all().filter(({ waitlist }) => waitlist).length, 0);
  const share = all(0.3).filter(({ waitlist }) => waitlist).length / 2_000;
  assert.ok(share > 0.26 && share < 0.34, String(share));
  const others = (people: ReturnType<typeof all>) => people.map(({ random, ...rest }) => ({ ...rest, waitlist: undefined, next: random() }));
  assert.deepEqual(others(all(0.3)), others(all()));
});

test('somebody who gets a place in line is done, and only those who want one ask for it', async (t) => {
  const { server, seen } = await openServer(t, (reply, { path, body }) => reply(path === '/bookings' ? 201 : 200, { id: 'id', status: body.includes('"waitlist":true') ? 'waiting' : 'held', farePaise: 1 }));
  const { sent, visits } = await start(server, { ...crowd(100, 0.5), waiting: 0.5 });
  const { served, kinds } = summarize([{ asked: sent.length, sent, visits }], 1);
  const ended = (how: string) => visits.filter((visit) => visit.ended === how);
  assert.ok(ended('waiting').length > 20 && ended('held').length > 20 && ended('waiting').length + ended('held').length === 100, JSON.stringify(kinds));
  assert.ok(ended('waiting').every(({ booking }) => booking === 'id')); // So that the booking can be looked for later.
  assert.equal(served.count, 100);
  assert.equal(kinds.find(({ kind }) => kind === '201 waiting')?.count, ended('waiting').length);
  assert.equal(seen.filter(({ path }) => path !== '/bookings').length, ended('held').filter(({ number }) => makePerson(crowd(100, 0.5), number).then !== 'leave').length); // Nobody pays for a place in line.
});

test('whoever has to wait for their turn comes back when they are told, with the newest ticket, and their time in line is reported', async (t) => {
  const times = new Map<string, number>();
  const { server, seen } = await openServer(t, (reply, { path, key }) => {
    if (path !== '/bookings') return reply(200, {});
    const before = times.get(key) ?? 0;
    times.set(key, before + 1);
    const headers = { 'queue-ticket': `${key} ${before}` };
    if (before < 2) return reply(202, { status: 'queued', ahead: 5, askAgainInSeconds: 10, ticket: headers['queue-ticket'] }, headers);
    if (before === 2) return reply(503, { error: 'busy' }, headers);
    reply(409, { error: 'sold_out' }, headers);
  });
  const report = await start(server, crowd(30, 0.3)); // A pause is 20 ms long here, so they are told to come back after 200 ms.
  const { kinds, line, visits, served, seconds } = summarize([report], 20);
  assert.deepEqual(Object.fromEntries(kinds.map(({ kind, count }) => [kind, count])), { '202 queued': 60, '503 busy': 30, '409 sold_out': 30 });
  const byKey = [...Map.groupBy(seen, ({ key }) => key)];
  assert.equal(byKey.length, 30);
  for (const [key, tries] of byKey) assert.deepEqual(tries.map(({ ticket }) => ticket), [undefined, `${key} 0`, `${key} 1`, `${key} 2`]);
  // The line ends with the "busy", which is not the server's word about their turn any more.
  assert.equal(line.count, 30);
  assert.ok(line.p50 >= 400 && line.p50 < 600, String(line.p50));
  assert.ok(visits.p50 > line.p50 && served.p50 < 200, JSON.stringify({ visits, served }));
  assert.deepEqual([seconds[0]?.queued, seconds[0]?.failed], [60, 0]);
});

test('whoever gives up in line is counted by themselves, and nobody else has a time in line', async (t) => {
  const { server } = await openServer(t, (reply, { body }) => body.includes('"from":"A"') ? reply(202, { askAgainInSeconds: 5 }) : reply(409, { error: 'sold_out' }));
  const { ended, line, visits } = summarize([await start(server, crowd(60, 0.2), { patience: 500 })], 1);
  assert.ok((ended['gave up in line'] ?? 0) > 5 && (ended['sold out'] ?? 0) > 5 && Object.keys(ended).length === 2, JSON.stringify(ended));
  assert.deepEqual([line.count, visits.count], [0, ended['sold out']]);
});

test('some people want the quiet train, and their waiting is reported by itself', async (t) => {
  const { server, seen } = await openServer(t, (reply, { body, ticket }) => ticket === undefined && body.includes('"train":"10001"') ? reply(202, { askAgainInSeconds: 10 }, { 'queue-ticket': 'x' }) : reply(409, { error: 'sold_out' }, { 'queue-ticket': 'x' }));
  const { elsewhere, line, visits } = summarize([await start(server, { ...crowd(400, 0.5), elsewhere: 0.25 }, { quietTrain: '10001' })], 1);
  assert.ok(elsewhere.visits.count > 60 && elsewhere.visits.count < 140, String(elsewhere.visits.count));
  assert.equal(visits.count, 400);
  assert.deepEqual(elsewhere.line, line);
  assert.equal(line.count, elsewhere.visits.count);
  assert.equal(new Set(seen.filter(({ body }) => body.includes('"train":"10001"')).map(({ key }) => key)).size, line.count);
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
  // Node counts whole milliseconds, so both the timer that sends and the one that answers can end up to 1 ms early. On a quiet machine half take about 215.
  assert.ok(percentile(took, 0) >= 198 && percentile(took, 50) < 400, `${percentile(took, 0)} to ${percentile(took, 50)} ms`);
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
  for (const what of ['late', 'unread']) { // One in a hundred may be more than 50 ms late, and no more.
    const by = (delay: number) => ({ what: 'hold' as const, at: 0, late: 0, kind: '201', took: 300, unread: 0, [what]: delay });
    const oneIn = (requests: number) => summarize([{ asked: requests, sent: Array.from({ length: requests }, (_, each) => by(each === 0 ? 51 : 50)), visits: [] }], 1);
    assert.deepEqual([oneIn(100).counts, oneIn(99).counts], [true, false], what);
  }
});

test('answers that come while the tool itself is busy are counted as unread, and not only as slow', async (t) => {
  // In a thread of its own, so that it goes on answering while this program is busy.
  const thread = new Worker(`const server = require('node:http').createServer((request, response) => {
    request.resume().once('end', () => setTimeout(() => response.writeHead(409, { 'content-type': 'application/json' }).end('{"error":"sold_out"}'), 300));
  }).listen(0, '127.0.0.1', () => require('node:worker_threads').parentPort.postMessage(server.address().port));`, { eval: true });
  t.after(() => thread.terminate());
  const [port] = await once(thread, 'message') as [number];
  const server = `http://127.0.0.1:${port}`;
  setTimeout(() => { for (const end = performance.now() + 400; performance.now() < end;); }, 700); // This program does nothing else in that time.
  const report = await start(server, crowd(400, 1));
  const summary = summarize([report], 1);
  const busy = report.sent.filter(({ unread }) => unread > 200);
  const earlier = timesOf(report.sent.filter(({ at, took }) => at + took < 650).map(({ unread }) => unread)); // Read before that time. Afterwards come 160 late requests at once, and so do their answers.
  t.diagnostic(`${busy.length} of ${report.sent.length} answers may have lain there for more than 200 ms, and the ${earlier.count} from before for ${earlier.p50} ms (median)`);
  assert.ok(busy.length > 60, String(busy.length)); // 400 people a second, and 0.3 seconds for each: about 120 answers were on their way.
  assert.ok(earlier.count > 30 && earlier.p50 < 50, JSON.stringify(earlier)); // These are not blamed on the tool.
  assert.equal(summary.counts, false);
});

test('a "sold out" from memory does not make those who were let in look faster, and does not count as being let in', async (t) => {
  // Every second person was let in, which takes 100 ms. The others have a number, and hear at once that everything is gone: without a ticket (0023).
  let count = 0;
  const { server } = await openServer(t, (reply, { ticket }) => {
    if (ticket === undefined) return reply(202, { askAgainInSeconds: 5 }, { 'queue-ticket': 'x' });
    if ((count += 1) % 2 === 0) return reply(409, { error: 'sold_out' });
    setTimeout(() => reply(409, { error: 'sold_out' }, { 'queue-ticket': 'x' }), 100);
  });
  const { served, admitted, fromMemory, line, ended, afterFull, seconds } = summarize([await start(server, crowd(100, 0.4))], 20);
  assert.deepEqual([served.count, admitted.count, fromMemory.count, line.count, afterFull.count], [100, 50, 50, 50, 50]);
  assert.ok(admitted.p50 >= 95 && fromMemory.p50 < 95, JSON.stringify({ admitted, fromMemory }));
  assert.ok((seconds[0]?.p99 ?? 0) >= 95);
  assert.deepEqual([seconds[0]?.served, seconds[0]?.['from memory']], [50, 50]);
  assert.deepEqual(ended, { 'sold out': 100 });
});

test('times before and after the train is full are kept apart', () => {
  const at = (second: number, kind: string, took: number) => ({ what: 'hold' as const, at: second * 1_000 + 500, late: 0, kind, took, unread: 0 });
  const sent = [at(0, '201', 10), at(1, '201', 20), at(1, '201', 20), at(1, '409 sold_out', 30), at(2, '409 sold_out', 40), at(2, '409 sold_out', 40), at(2, '201', 40), at(3, '201', 50), at(3, '503 busy', 1)];
  const { fullAfter, beforeFull, afterFull } = summarize([{ asked: sent.length, sent, visits: [] }], 1);
  assert.deepEqual([fullAfter, beforeFull.count, beforeFull.highest, afterFull.count, afterFull.p50], [2, 4, 30, 4, 40]); // Refusals are in neither.
  const never = summarize([{ asked: 1, sent: [at(0, '201', 10)], visits: [] }], 1);
  assert.deepEqual([never.fullAfter, never.beforeFull.count, never.afterFull.count], [undefined, 1, 0]);
});

test('the answer "you are in line" has times of its own in each second', () => {
  const at = (second: number, kind: string, took: number) => ({ what: 'hold' as const, at: second * 1_000 + 500, late: 0, kind, took, unread: 0 });
  const sent = [at(0, '202 queued', 5), at(0, '202 queued', 900), at(0, '201', 20), at(1, '202 queued', 7), at(1, '201', 3_000)];
  const { seconds } = summarize([{ asked: sent.length, sent, visits: [] }], 1);
  assert.deepEqual(seconds.map(({ p99, queuedP99 }) => [p99, queuedP99]), [[20, 900], [3_000, 7]]);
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
