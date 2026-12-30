import { buildApp } from './app.ts';
import { stopOnOldTables } from './check-tables.ts';
import { readConfig } from './config.ts';
import { createPools, keepOpen } from './db.ts';

const config = readConfig(process.env);
const pools = createPools(config.databaseUrl);
const app = buildApp({
  pools, logger: { level: config.logLevel },
  holdSeconds: config.holdSeconds, paymentSecret: config.paymentSecret, queue: config.queue, allowedHosts: config.allowedHosts,
});

async function shutdown(signal: string): Promise<void> {
  app.log.info(`${signal} received, shutting down`);
  // Docker kills us after 10 seconds. Stop just before that, so the log says what happened.
  setTimeout(() => {
    app.log.error('shutdown took too long, stopping anyway');
    process.exit(1);
  }, 8_000).unref();
  try {
    await app.close();
  } catch (error) {
    app.log.error(error, 'shutdown failed');
    process.exitCode = 1;
  }
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

await stopOnOldTables(pools.buyers, (reason) => {
  app.log.fatal(reason);
  process.exit(1); // At once, because every request that is answered now could do harm.
});
await keepOpen(pools);
await app.listen({ host: config.host, port: config.port });
