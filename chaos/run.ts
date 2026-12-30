// Kills our servers, our workers and PostgreSQL at random while people hold, pay, cancel and wait in line. Afterwards check.ts looks for anything that was
// lost, done twice or given to the wrong person.
//   npm run chaos                      about a minute and a half, one minute of it with kills
//   npm run chaos -- --seconds 600     longer
// PostgreSQL runs in a container of its own, so the running service and the tests are not touched. "--keep" leaves it there afterwards, to look into it.
// After Ctrl+C it stays as well. The first line that this program prints says how to remove it.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { Client } from 'pg';
import type { Booking } from '../src/bookings.ts';
import { migrate } from '../src/migrate.ts';
import { buildOutside } from '../simulated/outside.ts';
import { findProblems, findProblemsNow, type Seen } from './check.ts';

const { values: options } = parseArgs({ options: { seconds: { type: 'string', default: '60' }, keep: { type: 'boolean', default: false } } });
const SECONDS = Number(options.seconds);
if (!(SECONDS >= 20 && SECONDS <= 3600)) throw new Error('--seconds must be from 20 to 3600');
const DATABASE = `tatkal-chaos-${process.pid}`; // The name of the container.
const PASSWORDS = { booking_app: 'only-for-chaos-app', booking_worker: 'only-for-chaos-worker' };
const [PAYMENT_SECRET, OUTSIDE_SECRET, QUEUE_SECRET] = [randomUUID(), randomUUID(), randomUUID()];
const STATIONS = ['A', 'B', 'C', 'D', 'E'];
const [TRAIN, DATE] = ['10000', '2030-01-01'];
const BERTHS = 6; // Few, so that people have to wait in line.
const BUYERS = 16; // At once.
const HOLD_SECONDS = 3;

const counts = {
  'bookings': 0, 'had to wait in line': 0, 'had to wait for their turn': 0, 'paid at once': 0, 'paid close to the deadline': 0, 'paid twice': 0, 'never paid': 0, 'cancelled': 0, 'gave up waiting': 0,
  'servers killed': 0, 'workers killed': 0, 'PostgreSQL killed': 0,
  'cut off or refused: bookings': 0, 'cut off or refused: cancellations': 0, 'cut off or refused: payment messages': 0,
  'looks at the rules during the run': 0, 'kills with a hold to end': 0, 'kills with a hold to end and people in line': 0,
};
const problems = new Set<string>();
const between = (lowest: number, highest: number) => lowest + Math.random() * (highest - lowest);
const docker = async (...args: string[]) => (await promisify(execFile)('docker', args)).stdout.trim();

async function listen(server: net.Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as net.AddressInfo).port;
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  const port = await listen(server);
  server.close();
  await once(server, 'close');
  return port;
}

const databasePort = await freePort();
const url = (user: string, password: string) => `postgres://${user}:${password}@127.0.0.1:${databasePort}/booking`;

async function asOwner<T>(work: (owner: Client) => Promise<T>): Promise<T> {
  const owner = new Client({ connectionString: url('booking', 'only-for-chaos'), connectionTimeoutMillis: 2_000, query_timeout: 10_000 });
  owner.on('error', () => undefined); // PostgreSQL was killed. The query that needs it fails by itself.
  await owner.connect();
  try {
    return await work(owner);
  } finally {
    await owner.end().catch(() => undefined);
  }
}

/** True if this error only says that PostgreSQL was killed, or is still starting. Every other error is a mistake of ours. */
function isDown(error: unknown): boolean {
  const { code = '', message = '' } = error as { code?: string; message?: string };
  return /^(ECONNREFUSED|ECONNRESET|EPIPE|57P0[123])$/.test(code) || /^(Connection terminated|timeout expired)/.test(message);
}

/** Repeats something that only works while PostgreSQL is up. */
async function onceUp<T>(work: (owner: Client) => Promise<T>): Promise<T> {
  for (const giveUp = Date.now() + 60_000; ; await sleep(300)) {
    try {
      return await asOwner(work);
    } catch (error) {
      if (Date.now() > giveUp) throw error;
    }
  }
}

interface Victim { kind: 'servers' | 'workers' | 'PostgreSQL'; start(): Promise<void>; kill(): Promise<void> }

/** One of our programs. If it ends by itself, that is a problem. */
function program(kind: 'servers' | 'workers', file: string, settings: Record<string, string>): Victim {
  let running: ChildProcess | undefined;
  return {
    kind,
    async start() {
      const { PATH = '', SystemRoot = '' } = process.env; // Nothing else from this machine. Windows opens no connections without SystemRoot.
      const child = spawn(process.execPath, [path.join(import.meta.dirname, '../src', file)], { env: { PATH, SystemRoot, ...settings }, stdio: ['ignore', 'ignore', 'pipe'] });
      let errors = '';
      child.stderr.on('data', (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-1_000); });
      child.once('exit', (code, signal) => {
        if (running === child) problems.add(`${file} stopped by itself with ${signal ?? `code ${code}`}: ${errors}`);
      });
      running = child;
      await once(child, 'spawn');
    },
    async kill() {
      const child = running;
      running = undefined; // So that the end is expected.
      if (!child || child.exitCode !== null || child.signalCode !== null) return; // It has already ended.
      child.kill('SIGKILL');
      await once(child, 'exit');
    },
  };
}

// "docker kill" gives all of PostgreSQL no time to finish anything, and its files stay. It is not a power cut: the disk keeps what it was told to write.
const postgres: Victim = {
  kind: 'PostgreSQL',
  start: async () => { await docker('start', DATABASE); },
  kill: async () => { await docker('kill', DATABASE); },
};

/** Shares the connections over the servers, as a load balancer would. If one does not answer, the other one gets it. */
function buildBalancer(ports: number[]): net.Server {
  let turn = 0;
  return net.createServer((near) => {
    near.on('error', () => undefined); // The buyer has gone.
    const connect = (left: number) => {
      const far = net.connect(ports[turn++ % ports.length] ?? 0, '127.0.0.1');
      let open = false;
      far.once('connect', () => {
        open = true;
        near.pipe(far).pipe(near);
      });
      far.on('error', () => {
        if (!open && left > 1) connect(left - 1);
        else near.destroy();
      });
      far.once('close', () => { if (open) near.destroy(); });
      near.once('close', () => far.destroy());
    };
    connect(ports.length);
  });
}

class ClearRefusal extends Error {}

/** Repeats a request until the answer is a clear one, as a good client does. */
async function ask(method: 'GET' | 'POST', address: string, failed?: keyof typeof counts, wish?: { key: string; body: object }): Promise<Booking> {
  let waited = false;
  let ticket: string | undefined; // For the waiting room. The two servers share no line, so their tickets have no common order (0022).
  for (const giveUp = Date.now() + 60_000; ; await sleep(between(50, 300))) {
    if (Date.now() > giveUp) throw new Error(`no clear answer from ${address} within a minute`);
    try {
      const response = await fetch(address, {
        method, signal: AbortSignal.timeout(6_000),
        headers: { connection: 'close', ...(wish && { 'content-type': 'application/json', 'idempotency-key': wish.key }), ...(ticket !== undefined && { 'queue-ticket': ticket }) },
        ...(wish && { body: JSON.stringify(wish.body) }),
      });
      ticket = response.headers.get('queue-ticket') ?? ticket; // Every answer has the newest one.
      const answer = await response.json() as Booking & { error?: string };
      if (response.status === 202) {
        if (!waited) counts['had to wait for their turn'] += 1;
        waited = true;
        continue;
      }
      if (response.ok) return answer;
      if (response.status < 500 && answer.error !== 'just_sold') throw new ClearRefusal(`${method} ${address}: ${response.status} ${answer.error}`);
    } catch (error) {
      if (error instanceof ClearRefusal) throw error;
    }
    if (failed) counts[failed] += 1;
  }
}

const buyers: string[] = []; // The booking of each buyer.
let keeping = 0;

/** One buyer gets a berth or waits for one, and then does one of the things that buyers do. */
async function buy(server: string, provider: string): Promise<void> {
  const from = randomInt(STATIONS.length - 1);
  const to = randomInt(from + 1, STATIONS.length);
  const wish = { key: randomUUID(), body: { train: TRAIN, date: DATE, class: 'SL', from: STATIONS[from], to: STATIONS[to], passengerName: 'Asha', waitlist: true } };
  const order = () => ask('POST', `${server}/bookings`, 'cut off or refused: bookings', wish);
  let booking = await order();
  const { id, farePaise: amountPaise } = booking;
  buyers.push(id);
  counts.bookings += 1;
  if (randomInt(5) === 0 && (await order()).id !== id) problems.add(`a repeated request got another booking than ${id}`);
  const cancel = async (why: 'cancelled' | 'gave up waiting') => {
    counts[why] += 1;
    await ask('POST', `${server}/bookings/${id}/cancel`, 'cut off or refused: cancellations');
  };

  const fromLine = booking.status === 'waiting';
  if (fromLine) counts['had to wait in line'] += 1;
  for (const patience = Date.now() + between(3_000, 15_000); booking.status === 'waiting'; await sleep(250)) {
    if (Date.now() > patience) return cancel('gave up waiting');
    booking = await ask('GET', `${server}/bookings/${id}`);
  }

  const pay = async (afterSeconds: number, copies = 1) => {
    const response = await fetch(`${provider}/pay`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bookingId: id, amountPaise, afterSeconds, copies }),
    });
    if (!response.ok) throw new Error(`the provider answered ${response.status}`);
    await response.body?.cancel();
  };
  const plan = Math.random();
  if (plan < 0.35) {
    counts['paid at once'] += 1;
    await pay(0, randomInt(1, 4)); // Up to three copies of the same message.
    if (keeping < 4 && plan < 0.1) { // Only a few keep their berth, or the train would soon be full for good.
      keeping += 1;
      return;
    }
    await sleep(between(0, 4_000));
    await cancel('cancelled');
  } else if (plan < 0.6) {
    counts['paid close to the deadline'] += 1;
    await pay(between(HOLD_SECONDS - 1, HOLD_SECONDS + 2));
    await sleep((HOLD_SECONDS + 3) * 1_000);
    await cancel('cancelled');
  } else if (plan < 0.7) {
    counts['paid twice'] += 1;
    await Promise.all([pay(between(0, 1)), pay(between(0, 1))]);
    await sleep(between(1_000, 3_000));
    await cancel('cancelled');
  } else if (plan < 0.9 && !fromLine) { // Somebody from the line would have 30 minutes, which is longer than we can wait.
    counts['never paid'] += 1;
  } else {
    await cancel('cancelled');
  }
}

/** Kills one victim after the other, and starts each of them again a moment later. Every sixth time it is PostgreSQL. */
async function killUntil(end: number, programs: Victim[]): Promise<void> {
  for (let n = 1; Date.now() < end; n += 1) {
    await sleep(between(500, 2_000));
    const victim = n % 6 === 0 ? postgres : programs[randomInt(programs.length)];
    if (!victim) continue;
    const now = await asOwner((owner) => owner.query<{ over: boolean; line: boolean }>(`SELECT
      EXISTS (SELECT FROM bookings WHERE status = 'held' AND hold_expires_at <= now()) AS over, EXISTS (SELECT FROM bookings WHERE status = 'waiting') AS line`)).catch(() => undefined);
    await victim.kill();
    counts[`${victim.kind} killed`] += 1;
    if (now?.rows[0]?.over) counts['kills with a hold to end'] += 1;
    if (now?.rows[0]?.over && now.rows[0].line) counts['kills with a hold to end and people in line'] += 1;
    await sleep(between(0, 500));
    await victim.start();
  }
}

const read = async <T>(address: string) => (await (await fetch(address)).json() as { items: T[]; repeats: number });

/** Waits until every hold has ended, every job is done, and our servers have accepted every payment message. Two minutes are enough for a job that failed three times. */
async function untilQuiet(provider: string): Promise<void> {
  for (const giveUp = Date.now() + 120_000; Date.now() < giveUp; await sleep(500)) {
    const { rows: [open] } = await onceUp((owner) => owner.query<{ count: number }>(`SELECT
      (SELECT count(*) FROM bookings WHERE status IN ('held', 'waiting'))::integer + (SELECT count(*) FROM outbox WHERE done_at IS NULL)::integer AS count`));
    const { items } = await read<{ copies: number; told: number }>(`${provider}/payments`);
    if (open?.count === 0 && items.every(({ copies, told }) => told === copies)) return;
  }
  console.log('Some work was still open after two minutes.'); // The check says what.
}

console.log(`Starting PostgreSQL. If you stop this run with Ctrl+C, remove it with: docker rm --force --volumes ${DATABASE}`);
// If the name is taken, this fails and leaves the other container alone. From then on it is ours, and removed even if it cannot start, as when its port is taken.
await docker('create', '--name', DATABASE, '--cpus', '2', '--memory', '1g', '--publish', `127.0.0.1:${databasePort}:5432`,
  '--env', 'POSTGRES_USER=booking', '--env', 'POSTGRES_PASSWORD=only-for-chaos', '--env', 'POSTGRES_DB=booking', await imageOfTheService());
let watching = true;
const victims: Victim[] = [];
const doors: net.Server[] = [];
try {
  await postgres.start();
  await onceUp((owner) => owner.query('SELECT 1'));
  await migrate(url('booking', 'only-for-chaos'), PASSWORDS);
  await asOwner(async (owner) => {
    await owner.query("INSERT INTO trains VALUES ($1, 'Chaos Express')", [TRAIN]);
    await owner.query('INSERT INTO stops SELECT $1, position - 1, station FROM unnest($2::text[]) WITH ORDINALITY AS s (station, position)', [TRAIN, STATIONS]);
    await owner.query("INSERT INTO fares VALUES ($1, 'SL', 15000)", [TRAIN]);
    await owner.query("INSERT INTO berths (train_number, class, coach, number) SELECT $1, 'SL', 'S1', n FROM generate_series(1, $2::integer) AS n", [TRAIN, BERTHS]);
    await owner.query('INSERT INTO runs (train_number, departs_on) VALUES ($1, $2)', [TRAIN, DATE]);
  });

  const ports = [await freePort(), await freePort()];
  const balancer = buildBalancer(ports);
  const server = `http://127.0.0.1:${await listen(balancer)}`;
  const outside = buildOutside({ serverUrl: server, paymentSecret: PAYMENT_SECRET, outsideSecret: OUTSIDE_SECRET,
    longestPause: 300, // So that a worker can die after the refund was paid, and before it has noted that.
    log: () => { counts['cut off or refused: payment messages'] += 1; } });
  const provider = `http://127.0.0.1:${await listen(outside)}`;
  doors.push(balancer, outside);
  victims.push(
    ...ports.map((port) => program('servers', 'server.ts', {
      DATABASE_URL: url('booking_app', PASSWORDS.booking_app), PORT: String(port), HOLD_SECONDS: String(HOLD_SECONDS), PAYMENT_SECRET, LOG_LEVEL: 'silent',
      QUEUE_SECRET, QUEUE_PER_SECOND: '20', // So slow that some have to wait.
    })),
    ...[1, 2].map(() => program('workers', 'worker.ts', { DATABASE_URL: url('booking_worker', PASSWORDS.booking_worker), OUTSIDE_URL: provider, OUTSIDE_SECRET })),
  );
  for (const victim of victims) await victim.start();
  await ask('GET', `${server}/health`);

  console.log(`Killing servers, workers and PostgreSQL at random for ${SECONDS} seconds...`);
  const end = Date.now() + SECONDS * 1_000;
  const watcher = (async () => { // These rules hold at every moment, not only at the end.
    for (; watching; await sleep(1_000)) {
      try {
        const found = await asOwner(findProblemsNow);
        counts['looks at the rules during the run'] += 1;
        for (const [rule, cases] of found) problems.add(`during the run: ${rule}: ${cases.join(', ')}`);
      } catch (error) {
        if (!isDown(error)) problems.add(`the rules could not be checked during the run: ${String(error)}`);
      }
    }
  })();
  await Promise.all([killUntil(end, victims), ...Array.from({ length: BUYERS }, async () => {
    while (Date.now() < end) {
      await buy(server, provider).catch((error: unknown) => problems.add(`a buyer got no good answer: ${String(error)}`));
      await sleep(between(0, 200));
    }
  })]);
  console.log('No more kills. Waiting until all work is done...');
  await untilQuiet(provider);
  watching = false;
  await watcher;

  const [payments, refunds, messages] = await Promise.all([
    read<Seen['payments'][number]>(`${provider}/payments`), read<Seen['refunds'][number]>(`${provider}/refunds`), read<Seen['messages'][number]>(`${provider}/passenger-messages`)]);
  const [found, ended] = await asOwner(async (owner) => [
    await findProblems(owner, { buyers, payments: payments.items, refunds: refunds.items, messages: messages.items }),
    (await owner.query<{ status: string; count: number }>('SELECT status, count(*)::integer AS count FROM bookings GROUP BY 1 ORDER BY 1')).rows,
  ] as const);
  for (const [rule, cases] of found) problems.add(`${rule}: ${cases.join(', ')}`);
  const results = {
    ...counts, ...Object.fromEntries(ended.map(({ status, count }) => [`in the end: ${status}`, count])),
    'payments': payments.items.length, 'refunds received': refunds.items.length, 'messages received': messages.items.length,
    'berths given to the line': messages.items.filter(({ kind }) => kind === 'berth_offered').length,
    'refunds and messages sent again, and ignored': refunds.repeats + messages.repeats,
  };
  for (const [what, count] of Object.entries(results)) console.log(`${String(count).padStart(6)}  ${what}`);
  // A run in which something never happened has not shown much.
  for (const [what, count] of Object.entries(results)) if (count === 0) problems.add(`the run was too short, because this never happened: ${what}`);
} finally {
  watching = false;
  await Promise.all(victims.map((victim) => victim.kill()));
  for (const door of doors) door.close();
  if (options.keep) console.log(`PostgreSQL is still there. To remove it: docker rm --force --volumes ${DATABASE}`);
  else await docker('rm', '--force', '--volumes', DATABASE);
}

for (const problem of problems) console.error(`PROBLEM  ${problem}`);
console.log(problems.size === 0 ? 'Nothing was lost, nothing was done twice, and nobody was passed over.' : `${problems.size} problems`);
process.exit(problems.size === 0 ? 0 : 1); // Does not wait for connections that are still open.

/** The same PostgreSQL as in compose.yaml. */
async function imageOfTheService(): Promise<string> {
  const image = /image: (postgres:\S+)/.exec(await readFile(path.join(import.meta.dirname, '../compose.yaml'), 'utf8'))?.[1];
  if (!image) throw new Error('compose.yaml names no image for PostgreSQL');
  return image;
}
