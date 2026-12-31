// The people of the opening rush (0021). They come at planned times, whether or not the server keeps up, so its delays cannot hide themselves.
import { createHash } from 'node:crypto';
import http from 'node:http';
import { signMessage } from '../src/payment-signature.ts';

/** Everything about one person is decided before the run, by the seed, so the same run can be made again. */
export interface Person {
  arrival: number; // Milliseconds after the start.
  key: string;
  from: string;
  to: string;
  /** What they do with a berth, and after how many pauses. */
  then: 'pay' | 'cancel' | 'leave';
  after: number;
  /** Asks for a place in line if nothing is free. */
  waitlist: boolean;
  /** Wants the quiet train, not the one that everybody wants. */
  elsewhere: boolean;
  random: () => number; // For how long they wait before they try again.
}

export interface Crowd {
  people: number;
  seconds: number;
  /** "rush": a third of them come in the first sixth of the time. "steady": evenly. */
  shape: 'rush' | 'steady';
  seed: number;
  stations: string[];
  /** The share of the people who would wait for a berth, from 0 to 1. */
  waiting?: number;
  /** The share of the people who want the quiet train, from 0 to 1. */
  elsewhere?: number;
}

/** The same numbers from 0 to 1 for the same seed (the generator "mulberry32"). */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The person with this number. Several programs can share a crowd, and each makes only its own part. */
export function makePerson({ people, seconds, shape, seed, stations, waiting = 0, elsewhere = 0 }: Crowd, number: number): Person {
  const hash = createHash('sha256').update(`${seed} ${number}`).digest();
  const random = randomFrom(hash.readUInt32LE(16));
  const early = shape === 'rush' && number < people / 3;
  const [begin, length] = shape === 'steady' ? [0, seconds] : early ? [0, seconds / 6] : [seconds / 6, seconds * 5 / 6];
  const from = Math.floor(random() * (stations.length - 1));
  const to = from + 1 + Math.floor(random() * (stations.length - 1 - from));
  const hex = hash.toString('hex');
  const fate = random();
  const then = fate < 0.7 ? 'pay' : fate < 0.8 ? 'cancel' : 'leave';
  return {
    arrival: (begin + random() * length) * 1_000,
    key: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`,
    from: stations[from] ?? '', to: stations[to] ?? '', then, after: 2 + random() * 8, random,
    waitlist: hash.readUInt32LE(20) / 2 ** 32 < waiting, // Not from random(), so that everything else about them stays the same whatever the share.
    elsewhere: hash.readUInt32LE(24) / 2 ** 32 < elsewhere,
  };
}

export interface Plan {
  server: string;
  startAt: number; // On the clock of the machine, so that several programs start together.
  crowd: Crowd;
  part: number; // This program plays every person whose number divided by "parts" leaves this rest.
  parts: number;
  train: string;
  quietTrain?: string;
  date: string;
  paymentSecret: string;
  patience: number; // Milliseconds after which somebody without a final answer gives up.
  timeout: number; // Milliseconds until a request counts as unanswered.
  pause: number; // Milliseconds before the first new try. Short only in tests.
  connections: number;
}

/** One line for each request. Times are in milliseconds, and count from when the request should have been sent. */
export interface Sent {
  what: 'hold' | 'pay' | 'cancel'; at: number; late: number; kind: string; took: number;
  /** For at most this long, the answer lay unread because this program was busy with others. That time is ours, not the server's. */
  unread: number;
  /** "Sold out" without a ticket: the server remembered it, and let nobody in for it (0023). */
  fromMemory?: true;
}
/** One line for each person. "asked" is when their last request was due. */
export interface Visit { number: number; ended: 'held' | 'waiting' | 'sold out' | 'refused' | 'gave up in line' | 'no final answer'; took: number; tries: number; asked: number; booking?: string;
  /** How long they stood in line in the waiting room, if they had to and were let in: from when they came until the request that got through was due. */
  line?: number;
  elsewhere?: boolean;
}
/** "asked" is counted when a request is made, and "sent" is written when it ends, so they show whether one was lost. */
export interface Report { asked: number; sent: Sent[]; visits: Visit[] }

interface Answer { kind: string; ticket?: string; body: { id?: string; farePaise?: number; status?: string; error?: string; askAgainInSeconds?: number } }

const isFromMemory = (kind: string, ticket: string | undefined) => kind === '409 sold_out' && ticket === undefined;

const round = (milliseconds: number) => Math.round(milliseconds * 10) / 10;

/** Plays this program's part of the crowd. It always ends: nobody waits longer than their patience, and no request longer than its time limit. */
export async function play(plan: Plan): Promise<Report> {
  const { hostname, port } = new URL(plan.server);
  const agent = new http.Agent({ keepAlive: true, maxSockets: plan.connections });
  const zero = performance.now() + plan.startAt - Date.now();
  const now = () => performance.now() - zero;
  const until = (at: number) => new Promise<void>((resolve) => { setTimeout(resolve, Math.max(0, at - now())); });
  const report: Report = { asked: 0, sent: [], visits: [] };
  // When the last two rounds began in which this program looked for news. What it reads now has come after the first of them.
  let rounds: [number, number] = [now(), now()];
  const watch = setInterval(() => { rounds = [rounds[1], now()]; }, 5);

  const send = (what: Sent['what'], at: number, path: string, headers: Record<string, string>, body?: string) => new Promise<Answer>((resolve) => {
    report.asked += 1;
    let late: number | undefined;
    let open = true;
    const finish = (kind: string, answer: Answer['body'] = {}, ticket?: string) => {
      if (!open) return;
      open = false;
      clearTimeout(limit);
      report.sent.push({ what, at: round(at), late: round(late ?? now() - at), kind, took: round(now() - at), unread: round(now() - rounds[0]), ...(isFromMemory(kind, ticket) && { fromMemory: true }) });
      resolve({ kind, body: answer, ...(ticket !== undefined && { ticket }) });
    };
    const request = http.request({ agent, hostname, port, path, method: 'POST', headers: { ...headers, ...(body !== undefined && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }) } });
    const limit = setTimeout(() => {
      finish(late === undefined ? 'never sent' : 'timeout'); // Never sent: all our connections were busy the whole time.
      request.destroy();
    }, at + plan.timeout - now());
    // It has a connection from here on. If that must still be opened, the server makes it wait, not we.
    request.once('socket', () => { late = now() - at; });
    request.on('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED' ? 'refused' : 'cut off'));
    request.once('response', (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (chunk: string) => { text += chunk; });
      response.once('end', () => {
        const answer = readJson(text);
        const { statusCode, headers: { 'queue-ticket': ticket } } = response;
        const more = statusCode === 201 && answer.status === 'waiting' ? 'waiting' : statusCode === 202 ? 'queued' : answer.error ?? '';
        finish(`${statusCode} ${more}`.trim(), answer, typeof ticket === 'string' ? ticket : undefined);
      });
      response.once('close', () => finish('cut off')); // Without an end.
    });
    request.end(body);
  });

  /** Sends it again and again with growing pauses, as a careful program does. Returns undefined if their patience ends first. */
  const insist = async (person: Person, first: number, isFinal: (kind: string) => boolean, ask: (at: number) => Promise<Answer>) => {
    let at = first;
    for (let tries = 1, troubles = 0; ; tries += 1) {
      await until(at);
      const answer = await ask(at);
      if (isFinal(answer.kind)) return { answer, tries, asked: at };
      // Not their turn yet: when the server says. Somebody was faster: again very soon. Any trouble: after about one pause, then two, up to eight.
      const pause = plan.pause * (answer.kind === '202 queued' ? answer.body.askAgainInSeconds ?? 1 : answer.kind === '409 just_sold' ? 0.1 + person.random() * 0.4 : Math.min(2 ** troubles++, 8) * (1 + person.random() / 2));
      const next = now() + pause;
      if (next > first + plan.patience) return { answer: undefined, tries, asked: at };
      at = next;
    }
  };

  const visit = async (number: number) => {
    const person = makePerson(plan.crowd, number);
    const wish = JSON.stringify({ train: person.elsewhere ? plan.quietTrain : plan.train, date: plan.date, class: 'SL', from: person.from, to: person.to, passengerName: 'Asha', ...(person.waitlist && { waitlist: true }) });
    let ticket: string | undefined;
    let line: { left?: number } | undefined; // Only for those who had to stand in line.
    const { answer, tries, asked } = await insist(person, person.arrival, (kind) => /^(201\b.*|409 sold_out|4(?!0[89]|29)\d\d\b.*)$/.test(kind), async (at) => {
      const heard = await send('hold', at, '/bookings', { 'idempotency-key': person.key, ...(ticket !== undefined && { 'queue-ticket': ticket }) }, wish);
      ticket = heard.ticket ?? ticket;
      if (heard.kind === '202 queued') line = {}; // Also if they had been let in, and lost their turn.
      else if (line && /^\d/.test(heard.kind) && !isFromMemory(heard.kind, heard.ticket)) line.left ??= at - person.arrival;
      return heard;
    });
    const ended = !answer ? line && line.left === undefined ? 'gave up in line' : 'no final answer' : answer.kind === '201' ? 'held' : answer.kind === '201 waiting' ? 'waiting' : answer.kind === '409 sold_out' ? 'sold out' : 'refused';
    const { id, farePaise } = answer?.body ?? {};
    report.visits.push({ number, ended, took: round(now() - person.arrival), tries, asked: round(asked), ...((ended === 'held' || ended === 'waiting') && { booking: id }), ...(line?.left !== undefined && { line: round(line.left) }), ...(person.elsewhere && { elsewhere: true }) });
    if (ended !== 'held' || person.then === 'leave') return;
    const next = now() + person.after * plan.pause;
    const isDone = (kind: string) => /^(200|4)/.test(kind);
    if (person.then === 'cancel') await insist(person, next, isDone, (at) => send('cancel', at, `/bookings/${id}/cancel`, {}));
    else await insist(person, next, isDone, (at) => { // The payment provider tells the server.
      const message = JSON.stringify({ type: 'payment.succeeded', paymentId: `rush-${number}`, bookingId: id, amountPaise: farePaise });
      return send('pay', at, '/payments/messages', { 'payment-signature': signMessage('payment', plan.paymentSecret, message) }, message);
    });
  };

  const numbers = Array.from({ length: plan.crowd.people }, (_, number) => number).filter((number) => number % plan.parts === plan.part);
  await Promise.all(numbers.map(visit));
  clearInterval(watch);
  agent.destroy();
  return report;
}

function readJson(text: string): Answer['body'] {
  try {
    return JSON.parse(text) as Answer['body'];
  } catch {
    return {};
  }
}
