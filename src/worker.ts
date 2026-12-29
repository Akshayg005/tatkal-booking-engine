// The second program (0019): it ends holds that nobody paid for, and sends messages and refunds. Several may run at once.
import { writeFile } from 'node:fs/promises';
import { stopOnOldTables } from './check-tables.ts';
import { readWorkerConfig } from './config.ts';
import { createPool, surviveLostConnections } from './db.ts';
import { doJob, expireHolds, type Log, type Resting } from './jobs.ts';
import { logSerializers } from './logging.ts';
import { repeat } from './repeat.ts';

// Lanes for each kind of job. A lane has one job at a time, so a program that does not answer blocks only its own kind, and one slow job only its
// lane. Together with ending holds they never need more than the 10 connections of the pool.
const LANES = 4;

const { databaseUrl, outside, healthFile } = readWorkerConfig(process.env);
const pool = createPool(databaseUrl);
const stopping = new AbortController();
// The same form as the server's log.
const log: Log = (level, msg, { err, ...details }: { err?: unknown } = {}) => console.log(JSON.stringify({
  level: { info: 30, warn: 40, error: 50 }[level], time: Date.now(), ...details, ...(err === undefined ? {} : { err: logSerializers.err(err) }), msg,
}));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    log('info', `${signal} received, finishing the jobs in progress`); // If Docker loses patience first, they are sent again.
    stopping.abort();
  });
}

surviveLostConnections(pool, (reason) => log('error', 'lost a database connection', { reason }));
await stopOnOldTables(pool, (reason) => {
  log('error', reason);
  process.exit(1);
});
log('info', 'worker started');
const resting: Resting = new Map();
const options = { log, stop: stopping.signal, onHang: () => process.exit(1) }; // Docker starts us again.
await Promise.all([
  repeat('ending holds', async () => {
    const { ended, more } = await expireHolds(pool, resting, log);
    if (ended > 0) log('info', 'holds ended', { ended });
    // Nobody can ask the worker how it is, so it leaves a sign after each round in which the database answered. compose.yaml looks how old it is.
    if (healthFile) await writeFile(healthFile, '');
    return more;
  }, options),
  ...(['refund', 'message'] as const).flatMap((kind) => Array.from({ length: LANES }, () =>
    repeat(`sending a ${kind}`, () => doJob(pool, outside, kind, log), options))),
]);
await pool.end();
log('info', 'worker stopped');
