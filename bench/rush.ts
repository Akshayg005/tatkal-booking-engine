// The opening rush (0021): many thousands of people want a berth on one train, and most of them come in vain.
//   npm run rush                       100,000 people in a minute
//   npm run rush -- --short            a third of that in 20 seconds, so just as many each second
//   npm run rush -- --people 5000 --seconds 20 --steady      evenly, for the saturation curve
//   npm run rush -- --json file.json   also writes all numbers into a file
// Everything runs in containers of its own, on a network of its own, with the limits of compose.yaml. They are removed afterwards. The running service is not
// touched, but it takes processor time too. After Ctrl+C they stay: the first line that this program prints says how to remove them.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { Client } from 'pg';
import { findProblemsNow } from '../chaos/check.ts';
import { createPools } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { makePerson, type Crowd, type Plan, type Report, type Sent, type Visit } from './people.ts';
import { summarize, timesOf, type Summary, type Times } from './summary.ts';

const { values: options } = parseArgs({ options: {
  people: { type: 'string' }, seconds: { type: 'string' }, seed: { type: 'string', default: '1' }, programs: { type: 'string', default: '3' },
  patience: { type: 'string' }, short: { type: 'boolean', default: false }, steady: { type: 'boolean', default: false }, json: { type: 'string' },
} });
const number = (text: string | undefined, normal: number) => {
  const value = Number(text ?? normal);
  if (!Number.isInteger(value) || value < 0) throw new Error(`"${text}" must be a whole number`);
  return value;
};
const crowd: Crowd = {
  people: number(options.people, options.short ? 33_333 : 100_000), seconds: number(options.seconds, options.short ? 20 : 60),
  shape: options.steady ? 'steady' : 'rush', seed: number(options.seed, 1), stations: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'],
};
const PROGRAMS = number(options.programs, 3); // That play the crowd. One processor core each.
const PATIENCE = number(options.patience, options.short ? 15 : 30) * 1_000;
const NAME = `tatkal-rush-${process.pid}`;
const PASSWORDS = { booking_app: 'only-for-rush-app', booking_worker: 'only-for-rush-worker' };
const [PAYMENT_SECRET, OUTSIDE_SECRET] = [randomUUID(), randomUUID()];
const [TRAIN, DATE, BERTHS] = ['10000', '2030-01-01', 576];
const root = path.join(import.meta.dirname, '..');

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run('docker', args, { cwd: root, maxBuffer: 10 ** 7 })).stdout.trim();
const git = async (...args: string[]) => (await run('git', args, { cwd: root })).stdout.trim();

const LIMITS = { db: ['--cpus', '2', '--memory', '1g'], app: ['--cpus', '1', '--memory', '512m'], small: ['--cpus', '0.5', '--memory', '256m'], people: ['--cpus', '1', '--memory', '1g'] };
const FEW_FREEDOMS = ['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--pids-limit', '100', '--init'];
const LOGS = ['--log-driver', 'json-file', '--log-opt', 'max-size=300m']; // More than in compose.yaml, so that no error is pushed out before we read it.
const env = (settings: Record<string, string>) => Object.entries(settings).flatMap(([name, value]) => ['--env', `${name}=${value}`]);

let ownerUrl = '';
async function asOwner<T>(work: (owner: Client) => Promise<T>): Promise<T> {
  const owner = new Client({ connectionString: ownerUrl, connectionTimeoutMillis: 2_000, query_timeout: 60_000 });
  await owner.connect();
  try {
    return await work(owner);
  } finally {
    await owner.end();
  }
}

/** Repeats something until it works. */
async function until(what: string, work: () => Promise<unknown>): Promise<void> {
  for (const giveUp = Date.now() + 60_000; ; await sleep(200)) {
    const problem = await work().then(() => undefined, (error: unknown) => error);
    if (!problem) return;
    if (Date.now() > giveUp) throw new Error(`waited for a minute for ${what}`, { cause: problem });
  }
}

async function startService(): Promise<void> {
  const compose = await readFile(path.join(root, 'compose.yaml'), 'utf8');
  const [, postgres] = /image: (postgres:\S+)/.exec(compose) ?? [];
  if (!postgres) throw new Error('compose.yaml names no image for PostgreSQL');
  await docker('build', '--quiet', '--tag', 'tatkal-rush', '.');
  await docker('network', 'create', NAME);
  await docker('run', '--detach', '--name', `${NAME}-db`, '--network', NAME, '--network-alias', 'db', ...LIMITS.db, ...LOGS, '--publish', '127.0.0.1::5432',
    ...env({ POSTGRES_USER: 'booking', POSTGRES_PASSWORD: 'only-for-rush', POSTGRES_DB: 'booking' }), postgres, 'postgres', '-c', 'log_min_error_statement=panic', '-c', 'log_error_verbosity=terse');
  ownerUrl = `postgres://booking:only-for-rush@${await docker('port', `${NAME}-db`, '5432')}/booking`;
  await until('PostgreSQL', () => asOwner((owner) => owner.query('SELECT 1')));
  await migrate(ownerUrl, PASSWORDS);
  await asOwner(async (owner) => {
    await owner.query("INSERT INTO trains VALUES ($1, 'Rush Express')", [TRAIN]);
    await owner.query('INSERT INTO stops SELECT $1, position - 1, station FROM unnest($2::text[]) WITH ORDINALITY AS s (station, position)', [TRAIN, crowd.stations]);
    await owner.query("INSERT INTO fares VALUES ($1, 'SL', 15000)", [TRAIN]);
    await owner.query("INSERT INTO berths (train_number, class, coach, number) SELECT $1, 'SL', 'S' || (n / 72 + 1), n % 72 + 1 FROM generate_series(0, $2::integer - 1) AS n", [TRAIN, BERTHS]);
    await owner.query('INSERT INTO runs (train_number, departs_on) VALUES ($1, $2)', [TRAIN, DATE]);
    await owner.query('ANALYZE'); // As setup.ts does.
  });
  const program = (name: string, limits: string[], settings: Record<string, string>, ...command: string[]) =>
    docker('run', '--detach', '--name', `${NAME}-${name}`, '--network', NAME, '--network-alias', name, ...limits, ...FEW_FREEDOMS, ...LOGS, ...env(settings), 'tatkal-rush', ...command);
  await program('outside', LIMITS.small, { HOST: '0.0.0.0', SERVER_URL: 'http://app:3000', PAYMENT_SECRET, OUTSIDE_SECRET, ALLOWED_HOSTS: 'outside' }, 'node', 'simulated/start.ts');
  await program('app', LIMITS.app, { DATABASE_URL: `postgres://booking_app:${PASSWORDS.booking_app}@db:5432/booking`, HOST: '0.0.0.0', PAYMENT_SECRET, ALLOWED_HOSTS: 'app,127.0.0.1' });
  await program('worker', LIMITS.small, { DATABASE_URL: `postgres://booking_worker:${PASSWORDS.booking_worker}@db:5432/booking`, OUTSIDE_URL: 'http://outside:4000', OUTSIDE_SECRET }, 'node', 'src/worker.ts');
  await until('the server', () => docker('exec', `${NAME}-app`, 'node', '-e', "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"));
}

/** Starts one program that plays its part, and reads what it saw. */
async function playPart(part: number, startAt: number): Promise<Report> {
  const plan: Plan = { server: 'http://app:3000', startAt, crowd, part, parts: PROGRAMS, train: TRAIN, date: DATE, paymentSecret: PAYMENT_SECRET, patience: PATIENCE, timeout: 10_000, pause: 1_000, connections: 10_000 };
  const child = spawn('docker', ['run', '--rm', '--name', `${NAME}-people-${part}`, '--network', NAME, ...LIMITS.people, ...FEW_FREEDOMS, '--ulimit', 'nofile=20000', '--log-driver', 'none',
    '--volume', `${path.join(root, 'bench')}:/app/bench:ro`, ...env({ PLAN: JSON.stringify(plan) }), 'tatkal-rush', 'node', 'bench/people-start.ts'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const report: Report = { asked: -1, sent: [], visits: [] };
  for await (const line of createInterface({ input: child.stdout })) {
    const values = JSON.parse(line) as number | [string, number, number, string, number] | [number, Visit['ended'], number, number, string | null];
    if (typeof values === 'number') report.asked = values;
    else if (typeof values[0] === 'string') report.sent.push({ what: values[0] as Sent['what'], at: values[1] as number, late: values[2], kind: values[3] as string, took: values[4] as number });
    else report.visits.push({ number: values[0], ended: values[1] as Visit['ended'], took: values[2], tries: values[3] as number, ...(values[4] !== null && { booking: String(values[4]) }) });
  }
  if (report.asked !== report.sent.length) throw new Error(`program ${part} of the crowd made ${report.asked} requests, but reported ${report.sent.length}`);
  return report;
}

/** How busy each container is, in % of one processor core, as Docker says about once a second. */
function watchContainers(): () => Record<string, Times> {
  const seen: Record<string, number[]> = {};
  const child = spawn('docker', ['stats', '--format', '{{.Name}} {{.CPUPerc}}'], { stdio: ['ignore', 'pipe', 'ignore'] });
  createInterface({ input: child.stdout }).on('line', (line) => {
    const [, name, busy] = new RegExp(`${NAME}-(\\S+) ([\\d.]+)%`).exec(line) ?? [];
    if (name) (seen[name] ??= []).push(Number(busy));
  });
  return () => {
    child.kill();
    return Object.fromEntries(Object.entries(seen).map(([name, values]) => [name, timesOf(values)]));
  };
}

/** What may never happen, whatever the load. Looks into the database, and compares it with what the people were told. */
async function findViolations(visits: Visit[]): Promise<string[]> {
  const held = visits.filter(({ ended }) => ended === 'held');
  const violations = await asOwner(async (owner) => {
    const found = [...await findProblemsNow(owner)].map(([rule, cases]) => `${rule}: ${cases.join(', ')}`);
    const { rows } = await owner.query<{ rule: string; count: number }>(`
      WITH told AS (SELECT * FROM unnest($1::uuid[], $2::uuid[]) AS t (key, id)), keys AS (SELECT unnest($3::uuid[]) AS key)
      SELECT 'I3: somebody was told of a booking that is not there, or not theirs' AS rule, count(*)::integer FROM told LEFT JOIN bookings k ON k.id = told.id AND k.idempotency_key = told.key WHERE k.id IS NULL
      UNION ALL SELECT 'I3: a booking that nobody asked for', count(*)::integer FROM bookings k WHERE NOT EXISTS (SELECT FROM keys WHERE key = k.idempotency_key)
      UNION ALL SELECT 'I6: a payment is neither used nor refunded, or both', count(*)::integer FROM payments p
        WHERE EXISTS (SELECT FROM bookings WHERE payment_id = p.id AND status = 'confirmed') = EXISTS (SELECT FROM outbox WHERE payment_id = p.id AND kind = 'refund')`,
    [held.map((visit) => makePerson(crowd, visit.number).key), held.map(({ booking }) => booking), Array.from({ length: crowd.people }, (_, each) => makePerson(crowd, each).key)]);
    return [...found, ...rows.filter(({ count }) => count > 0).map(({ rule, count }) => `${rule}: ${count}`)];
  });
  if (visits.length !== crowd.people) violations.push(`the tool lost somebody: ${visits.length} of ${crowd.people} people came back`);
  return violations;
}

/** What the server and the worker logged as an error, and how often. */
async function readErrors(): Promise<Record<string, number>> {
  const errors: Record<string, number> = {};
  for (const name of ['app', 'worker']) {
    const child = spawn('docker', ['logs', `${NAME}-${name}`], { stdio: ['ignore', 'pipe', 'ignore'] });
    for await (const line of createInterface({ input: child.stdout })) {
      if (!/"level":[56]0/.test(line)) continue;
      const { msg, err, reason } = JSON.parse(line) as { msg: string; err?: { message?: string; code?: string }; reason?: string };
      const text = [name, msg, err?.code, err?.message ?? reason].filter(Boolean).join(': ');
      errors[text] = (errors[text] ?? 0) + 1;
    }
  }
  return errors;
}

async function readConditions(): Promise<Record<string, unknown>> {
  const pools = createPools('postgres://nobody@localhost/none'); // Opens no connection.
  return {
    commit: await git('rev-parse', '--short', 'HEAD'), 'uncommitted changes': await git('status', '--porcelain', '--', 'src', 'bench', 'migrations', 'simulated') !== '',
    date: new Date().toISOString(), processor: os.cpus()[0]?.model.trim(), 'logical cores': os.cpus().length, 'other containers running': (await docker('ps', '--format', '{{.Names}}')).split('\n').filter((name) => name && !name.startsWith(NAME)),
    limits: Object.fromEntries(Object.entries(LIMITS).map(([name, [, cpus, , memory]]) => [name, `${cpus} cores, ${memory}`])),
    pools: Object.fromEntries(Object.entries(pools).map(([name, pool]: [string, { options: { max: number } }]) => [name, pool.options.max])),
    train: `${BERTHS} berths, ${crowd.stations.length} stops`, ...crowd, stations: undefined, programs: PROGRAMS, 'patience in seconds': PATIENCE / 1_000,
  };
}

const ms = (value: number) => Number.isNaN(value) ? '-' : value >= 10 ? String(Math.round(value)) : value.toFixed(1);
function print(summary: Summary, busy: Record<string, Times>): void {
  const times = ({ count, p50, p95, p99, highest }: Times) => ({ count, 'half, ms': ms(p50), '95%, ms': ms(p95), '99%, ms': ms(p99), 'slowest, ms': ms(highest) });
  console.log('\nEvery request, by its answer. Times count from when it should have been sent.');
  console.table(Object.fromEntries(summary.kinds.map(({ what, kind, ...rest }) => [`${what}: ${kind}`, times(rest)])));
  console.log('Hold requests that were served, and whole visits from arrival to final answer:');
  console.table({ 'served requests': times(summary.served), 'whole visits': times(summary.visits), 'the tool was late by': times(summary.late) });
  console.log('Second by second:');
  console.table(summary.seconds.map(({ p99, ...rest }) => ({ ...rest, 'served, 99% in ms': ms(p99) })));
  console.log('Busy, in % of one processor core:');
  console.table(Object.fromEntries(Object.entries(busy).map(([name, { p50, highest }]) => [name, { half: ms(p50), most: ms(highest) }])));
  console.log('How the visits ended:', summary.ended);
}

console.log(`If you stop this with Ctrl+C, remove what stays: docker rm --force --volumes $(docker ps --all --quiet --filter name=^${NAME}-) and docker network rm ${NAME}`);
try {
  await startService();
  const conditions = await readConditions();
  console.log(conditions);
  const startAt = Date.now() + 4_000 + crowd.people / 50; // The programs need a moment to start and to make up their people.
  const parts = Array.from({ length: PROGRAMS }, (_, part) => playPart(part, startAt));
  const stopWatching = watchContainers();
  const reports = await Promise.all(parts);
  const busy = stopWatching();
  const summary = summarize(reports, Math.max(1, Math.round(crowd.seconds / 30)));
  const errors = await readErrors();
  const violations = await findViolations(reports.flatMap(({ visits }) => visits));
  print(summary, busy);
  console.log('Errors in the logs of the server and the worker:', errors);
  if (options.json) await writeFile(options.json, `${JSON.stringify({ conditions, summary, busy, errors, violations }, undefined, 2)}\n`);
  if (!summary.counts) console.log(`This run does NOT count: ${(summary.lateShare * 100).toFixed(1)}% of the requests were sent more than 50 ms late, so the tool was too slow.`);
  if (violations.length > 0) {
    console.log('VIOLATIONS:', violations);
    process.exitCode = 1;
  } else {
    console.log('No violations.');
  }
} finally {
  const left = (await docker('ps', '--all', '--quiet', '--filter', `name=^${NAME}-`)).split('\n').filter(Boolean);
  if (left.length > 0) await docker('rm', '--force', '--volumes', ...left);
  await docker('network', 'rm', NAME).catch(() => undefined);
}
