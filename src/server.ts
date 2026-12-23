import { buildApp } from './app.ts';
import { readConfig } from './config.ts';
import { createPool } from './db.ts';

const config = readConfig(process.env);
const app = buildApp({ pool: createPool(config.databaseUrl), logger: { level: config.logLevel } });

// Finish the requests already in progress, then close the database connections.
async function shutdown(signal: string): Promise<void> {
  app.log.info(`${signal} received, shutting down`);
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
