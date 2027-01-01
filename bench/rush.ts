// The opening rush (0021): many thousands of people want a berth on one train, and most of them come in vain.
//   npm run rush                       100,000 people in a minute
//   npm run rush -- --short            a third of that in 20 seconds, so just as many each second
//   npm run rush -- --people 5000 --seconds 20 --steady      evenly, for the saturation curve
//   npm run rush -- --waiting 30       30 of 100 people ask for a place in line if nothing is free
//   npm run rush -- --door 200         the waiting room lets in 200 people per second
//   npm run rush -- --elsewhere 1      1 of 100 people wants another, quiet train
//   npm run rush -- --json file.json   also writes all numbers into a file
//   npm run rush -- --planning         also measures how long PostgreSQL plans each statement. It makes the database a little slower.
//   npm run rush -- --plans file.log   also keeps how PostgreSQL ran one in 20 statements (auto_explain). It makes the database a little slower.
//   npm run rush -- --profile folder   also writes down what the server's thread was doing, for bench/profile.ts. It makes the server a little slower.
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
import { DOOR_PER_SECOND } from '../src/config.ts';
import { createPools } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { compareWithTold, type Comparison } from './check.ts';
import { makePerson, type Crowd, type Plan, type Report, type Visit } from './people.ts';
import { readReport } from './report-lines.ts';
import { summarize, timesOf, type Summary, type Times } from './summary.ts';

const { values: options } = parseArgs({ options: {
  people: { type: 'string' }, seconds: { type: 'string' }, seed: { type: 'string', default: '1' }, programs: { type: 'string', default: '3' },
  patience: { type: 'string' }, short: { type: 'boolean', default: false }, steady: { type: 'boolean', default: false }, json: { type: 'string' }, profile: { type: 'string' }, plans: { type: 'string' }, waiting: { type: 'string' }, door: { type: 'string' }, elsewhere: { type: 'string' }, planning: { type: 'boolean', default: false },
} });
const number = (text: string | undefined, normal: number) => {
  const value = Number(text ?? normal);
  if (!Number.isInteger(value) || value < 0) throw new Error(`"${text}" must be a whole number`);
  return value;
};
const crowd: Crowd = {
  people: number(options.people, options.short ? 33_333 : 100_000), seconds: number(options.seconds, options.short ? 20 : 60),
  shape: options.steady ? 'steady' : 'rush', seed: number(options.seed, 1), stations: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'], waiting: number(options.waiting, 0) / 100,
  elsewhere: number(options.elsewhere, 0) / 100,
};
const PROGRAMS = number(options.programs, 3); // That play the crowd. One processor core each.
const PATIENCE = number(options.patience, options.short ? 15 : 30) * 1_000;
const DOOR = number(options.door, DOOR_PER_SECOND);
const NAME = `tatkal-rush-${process.pid}`;
const PASSWORDS = { booking_app: 'only-for-rush-app', booking_worker: 'only-for-rush-worker' };
const [PAYMENT_SECRET, OUTSIDE_SECRET, QUEUE_SECRET] = [randomUUID(), randomUUID(), randomUUID()];
const [TRAIN, QUIET, DATE, BERTHS] = ['10000', '10001', '2030-01-01', 576];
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

async function addTrain(owner: Client, train: string): Promise<void> {
  await owner.query("INSERT INTO trains VALUES ($1, 'Rush Express')", [train]);
  await owner.query('INSERT INTO stops SELECT $1, position - 1, station FROM unnest($2::text[]) WITH ORDINALITY AS s (station, position)', [train, crowd.stations]);
  await owner.query("INSERT INTO fares VALUES ($1, 'SL', 15000)", [train]);
  await owner.query("INSERT INTO berths (train_number, class, coach, number) SELECT $1, 'SL', 'S' || (n / 72 + 1), n % 72 + 1 FROM generate_series(0, $2::integer - 1) AS n", [train, BERTHS]);
  await owner.query('INSERT INTO runs (train_number, departs_on) VALUES ($1, $2)', [train, DATE]);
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
    ...env({ POSTGRES_USER: 'booking', POSTGRES_PASSWORD: 'only-for-rush', POSTGRES_DB: 'booking' }), postgres, 'postgres', '-c', 'log_min_error_statement=panic', '-c', 'log_error_verbosity=terse',
    '-c', `shared_preload_libraries=pg_stat_statements${options.plans === undefined ? '' : ',auto_explain'}`, '-c', 'pg_stat_statements.track=all', '-c', 'pg_stat_statements.track_utility=off', '-c', `pg_stat_statements.track_planning=${options.planning ? 'on' : 'off'}`,
    ...(options.plans === undefined ? [] : ['auto_explain.log_min_duration=0', 'auto_explain.sample_rate=0.05', 'auto_explain.log_analyze=on', 'auto_explain.log_timing=off', 'log_autovacuum_min_duration=0', 'log_checkpoints=on', 'log_line_prefix=%m '].flatMap((setting) => ['-c', setting]))); // Counts what each statement costs. Only here.
  ownerUrl = `postgres://booking:only-for-rush@${await docker('port', `${NAME}-db`, '5432')}/booking`;
  await until('PostgreSQL', () => asOwner((owner) => owner.query('SELECT 1')));
  await migrate(ownerUrl, PASSWORDS);
  await asOwner(async (owner) => {
    await owner.query('CREATE EXTENSION pg_stat_statements');
    for (const train of [TRAIN, QUIET]) await addTrain(owner, train);
    await owner.query('ANALYZE'); // As setup.ts does.
    await owner.query('SELECT pg_stat_statements_reset()');
  });
  const program = (name: string, limits: string[], settings: Record<string, string>, ...command: string[]) =>
    docker('run', '--detach', '--name', `${NAME}-${name}`, '--network', NAME, '--network-alias', name, ...limits, ...FEW_FREEDOMS, ...LOGS, ...env(settings), 'tatkal-rush', ...command);
  await program('outside', LIMITS.small, { HOST: '0.0.0.0', SERVER_URL: 'http://app:3000', PAYMENT_SECRET, OUTSIDE_SECRET, ALLOWED_HOSTS: 'outside' }, 'node', 'simulated/start.ts');
  const profile = options.profile === undefined ? [] : ['--volume', `${path.resolve(options.profile)}:/profile`];
  await program('app', [...LIMITS.app, ...profile], { DATABASE_URL: `postgres://booking_app:${PASSWORDS.booking_app}@db:5432/booking`, HOST: '0.0.0.0', PAYMENT_SECRET, QUEUE_SECRET, QUEUE_PER_SECOND: String(DOOR), ALLOWED_HOSTS: 'app,127.0.0.1' },
    ...(options.profile === undefined ? [] : ['node', '--cpu-prof', '--cpu-prof-dir=/profile', 'src/server.ts']));
  await program('worker', LIMITS.small, { DATABASE_URL: `postgres://booking_worker:${PASSWORDS.booking_worker}@db:5432/booking`, OUTSIDE_URL: 'http://outside:4000', OUTSIDE_SECRET }, 'node', 'src/worker.ts');
  await until('the server', () => docker('exec', `${NAME}-app`, 'node', '-e', "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"));
}

/** Starts one program that plays its part, and reads what it saw. */
async function playPart(part: number, startAt: number): Promise<Report> {
  const plan: Plan = { server: 'http://app:3000', startAt, crowd, part, parts: PROGRAMS, train: TRAIN, quietTrain: QUIET, date: DATE, paymentSecret: PAYMENT_SECRET, patience: PATIENCE, timeout: 10_000, pause: 1_000, connections: 10_000 };
  const child = spawn('docker', ['run', '--rm', '--name', `${NAME}-people-${part}`, '--network', NAME, ...LIMITS.people, ...FEW_FREEDOMS, '--ulimit', 'nofile=20000', '--log-driver', 'none',
    '--volume', `${path.join(root, 'bench')}:/app/bench:ro`, ...env({ PLAN: JSON.stringify(plan) }), 'tatkal-rush', 'node', 'bench/people-start.ts'], { stdio: ['ignore', 'pipe', 'inherit'] });
  return readReport(createInterface({ input: child.stdout }));
}

/** How busy each container is, in % of one processor core, as Docker says about once a second, and in which second of the run it said so. */
function watchContainers(startAt: number): () => { busy: Record<string, Times>; busyAt: Record<string, [second: number, busy: number][]> } {
  const seen: Record<string, [number, number][]> = {};
  const child = spawn('docker', ['stats', '--format', '{{.Name}} {{.CPUPerc}}'], { stdio: ['ignore', 'pipe', 'ignore'] });
  createInterface({ input: child.stdout }).on('line', (line) => {
    const [, name, busy] = new RegExp(`${NAME}-(\\S+) ([\\d.]+)%`).exec(line) ?? [];
    if (name) (seen[name] ??= []).push([Math.floor((Date.now() - startAt) / 1_000), Number(busy)]);
  });
  return () => {
    child.kill();
    return { busy: Object.fromEntries(Object.entries(seen).map(([name, values]) => [name, timesOf(values.map(([, each]) => each))])), busyAt: seen };
  };
}

/** What may never happen, whatever the load. Looks into the database, and compares it with what the people were told. */
async function findViolations(visits: Visit[], startAt: number): Promise<Comparison> {
  const told = visits.map(({ number: each, ended, booking, asked }) => ({ key: makePerson(crowd, each).key, ended: ended === 'gave up in line' ? 'no final answer' as const : ended, booking, askedAt: startAt + asked }));
  const { violations, ...holds } = await asOwner(async (owner) => {
    const found = [...await findProblemsNow(owner)].map(([rule, cases]) => `${rule}: ${cases.join(', ')}`);
    const compared = await compareWithTold(owner, told);
    return { ...compared, violations: [...found, ...compared.violations] };
  });
  if (visits.length !== crowd.people) violations.push(`the tool lost somebody: ${visits.length} of ${crowd.people} people came back`);
  return { violations, ...holds };
}

/** What PostgreSQL did by itself since it was started: it counts its tables again, and writes changes from memory to the disk (a checkpoint). Both can fall into a run. */
async function readUpkeep(): Promise<Record<string, unknown> | undefined> {
  return asOwner(async (owner) => (await owner.query<Record<string, unknown>>(`
    SELECT (SELECT autoanalyze_count FROM pg_stat_user_tables WHERE relname = 'bookings')::integer AS "times counted",
      (SELECT last_autoanalyze FROM pg_stat_user_tables WHERE relname = 'bookings') AS "last counted", (SELECT autovacuum_count FROM pg_stat_user_tables WHERE relname = 'bookings')::integer AS "times cleaned",
      num_timed::integer AS "planned checkpoints", num_requested::integer AS "other checkpoints", pg_postmaster_start_time() AS "database started" FROM pg_stat_checkpointer`)).rows[0]);
}

/** Which statements cost the most in the database, with those inside triggers by themselves. */
async function readStatements(): Promise<Record<string, unknown>[]> {
  return asOwner(async (owner) => (await owner.query<Record<string, unknown>>(`
    SELECT left(regexp_replace(query, '\\s+', ' ', 'g'), 70) AS statement, calls::integer, round(total_exec_time)::integer AS "ms in all", round(mean_exec_time::numeric, 2)::float AS "ms each",
      ${options.planning ? 'round((total_plan_time / calls)::numeric, 2)::float AS "planning, ms each", ' : ''}(shared_blks_hit / calls)::integer AS "blocks each", rows::integer
    FROM pg_stat_statements WHERE calls > 0 -- Zero if it was planned but never finished.
      AND userid <> (SELECT oid FROM pg_roles WHERE rolname = current_user) ORDER BY total_exec_time DESC LIMIT 12`)).rows);
}

/** What the server and the worker logged as an error, how often, and in which second of the run for the first and the last time. */
async function readErrors(startAt: number): Promise<Record<string, { count: number; first: number; last: number }>> {
  const errors: Record<string, { count: number; first: number; last: number }> = {};
  for (const name of ['app', 'worker']) {
    const child = spawn('docker', ['logs', `${NAME}-${name}`], { stdio: ['ignore', 'pipe', 'ignore'] });
    for await (const line of createInterface({ input: child.stdout })) {
      if (!/"level":[56]0/.test(line)) continue;
      const { time, msg, err, reason } = JSON.parse(line) as { time: number; msg: string; err?: { message?: string; code?: string }; reason?: string };
      const text = [name, msg, err?.code, err?.message ?? reason].filter(Boolean).join(': ');
      const second = Math.floor((time - startAt) / 1_000);
      errors[text] = { count: (errors[text]?.count ?? 0) + 1, first: errors[text]?.first ?? second, last: second };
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
    train: `${BERTHS} berths, ${crowd.stations.length} stops`, ...crowd, stations: undefined, programs: PROGRAMS, 'let in per second': DOOR, 'patience in seconds': PATIENCE / 1_000,
  };
}

const ms = (value: number) => Number.isNaN(value) ? '-' : value >= 10 ? String(Math.round(value)) : value.toFixed(1);
function print(summary: Summary, busy: Record<string, Times>): void {
  const times = ({ count, p50, p95, p99, highest }: Times) => ({ count, 'half, ms': ms(p50), '95%, ms': ms(p95), '99%, ms': ms(p99), 'slowest, ms': ms(highest) });
  console.log('\nEvery request, by its answer. Times count from when it should have been sent.');
  console.table(Object.fromEntries(summary.kinds.map(({ what, kind, ...rest }) => [`${what}: ${kind}`, times(rest)])));
  console.log('Hold requests that were served, and whole visits from arrival to final answer:');
  const [berths, places, soldOut] = ['201', '201 waiting', '409 sold_out'].map((kind) => summary.kinds.find((each) => each.what === 'hold' && each.kind === kind) ?? timesOf([]));
  console.table({
    'time in line, for those who had to wait': times(summary.line), 'served requests': times(summary.served), '  of these, let in (the target is about them)': times(summary.admitted), '  of these, "sold out" from memory': times(summary.fromMemory), 'a berth (201)': times(berths as Times), 'a place in line': times(places as Times), '"sold out", from memory or not': times(soldOut as Times),
    'let in before the train was full': times(summary.beforeFull), 'let in after that': times(summary.afterFull), 'whole visits': times(summary.visits),
    ...(summary.elsewhere.visits.count > 0 && { 'the quiet train: whole visits': times(summary.elsewhere.visits), '  time in line': times(summary.elsewhere.line) }),
    'the tool was late by': times(summary.late), 'an answer lay unread for': times(summary.unread),
  });
  console.log(`The train was full after ${summary.fullAfter ?? 'more than all'} seconds: from then on, more people heard "sold out" than got a berth.`);
  console.log('Second by second:');
  console.table(summary.seconds.map(({ p99, queuedP99, ...rest }) => ({ ...rest, 'let in, 99% in ms': ms(p99), '"queued", 99% in ms': ms(queuedP99) })));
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
  const stopWatching = watchContainers(startAt);
  const reports = await Promise.all(parts);
  const { busy, busyAt } = stopWatching();
  const summary = summarize(reports, Math.max(1, Math.round(crowd.seconds / 30)));
  const errors = await readErrors(startAt);
  // First without the checks: if one of them fails, the numbers of a long run are not lost. But then nothing is known about the promises, and the file says so.
  if (options.json) await writeFile(options.json, `${JSON.stringify({ conditions, summary, busy, busyAt, errors, violations: ['NOT CHECKED: the tool stopped before it had compared the bookings'] }, undefined, 2)}\n`);
  const { violations, ...holds } = await findViolations(reports.flatMap(({ visits }) => visits), startAt);
  const statements = await readStatements();
  const upkeep = { 'run started': new Date(startAt), ...await readUpkeep() };
  if (options.plans !== undefined) await writeFile(options.plans, (await run('docker', ['logs', `${NAME}-db`], { maxBuffer: 10 ** 9 })).stderr); // PostgreSQL writes its log there.
  if (options.profile !== undefined) await docker('stop', `${NAME}-app`); // It writes the profile when it ends.
  print(summary, busy);
  console.log('The statements that took most of the time in the database (blocks are 8 kB, read from memory):');
  console.table(statements);
  console.log('What the database did by itself:', upkeep);
  console.log(`Berths taken for people who never got an answer: ${holds.berthsNobodyKnowsOf}. Booked by a copy that had been cut off, while a later one was being answered: ${holds.bookedMeanwhile}.`);
  console.log('Errors in the logs of the server and the worker:', errors);
  if (options.json) await writeFile(options.json, `${JSON.stringify({ conditions, summary, busy, busyAt, statements, upkeep, ...holds, errors, violations }, undefined, 2)}\n`);
  const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
  if (!summary.counts) console.log(`This run does NOT count: the tool was too slow. It sent ${percent(summary.lateShare)} of the requests more than 50 ms late, and may have left ${percent(summary.unreadShare)} of the answers unread for longer than that.`);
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
