// The second program (0019): it ends holds that nobody paid for, and sends messages and refunds. Several may run at once.
import { readWorkerConfig } from './config.ts';
import { createPool, surviveLostConnections } from './db.ts';
import { doJobs, expireHolds, type Log } from './jobs.ts';
import { logSerializers } from './logging.ts';
import { repeat } from './repeat.ts';

const { databaseUrl, outsideUrl } = readWorkerConfig(process.env);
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
log('info', 'worker started');
const options = { log, stop: stopping.signal, onHang: () => process.exit(1) }; // Docker starts us again.
await Promise.all([ // Apart from each other, so that a slow provider never keeps a berth blocked.
  repeat('ending holds', async () => {
    const { ended, more } = await expireHolds(pool);
    if (ended > 0) log('info', 'holds ended', { ended });
    return more;
  }, options),
  repeat('sending jobs', () => doJobs(pool, outsideUrl, log), options),
]);
await pool.end();
log('info', 'worker stopped');
