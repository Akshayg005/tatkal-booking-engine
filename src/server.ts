import { buildApp } from './app.ts';
import { readConfig } from './config.ts';
import { createPool } from './db.ts';

const config = readConfig(process.env);
const app = buildApp({
  pool: createPool(config.databaseUrl), logger: { level: config.logLevel },
  holdSeconds: config.holdSeconds, paymentSecret: config.paymentSecret,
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

await app.listen({ host: config.host, port: config.port });
