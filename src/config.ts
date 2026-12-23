export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  logLevel: string;
}

/** Reads the settings once, at startup, so a bad setting stops the server before it takes requests. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  if (!env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set. It is the address of the PostgreSQL database.');
  }
  const port = env.PORT ?? '3000';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error(`PORT must be a whole number from 1 to 65535, but it is "${port}".`);
  }
  return {
    databaseUrl: env.DATABASE_URL,
    host: env.HOST ?? '127.0.0.1',
    port: Number(port),
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
