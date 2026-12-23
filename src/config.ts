export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  logLevel: string;
}

/** Reads the settings once, at startup, so a bad setting stops the server before it takes requests. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = env.DATABASE_URL ?? '';
  // The message leaves the value out, because it contains the password.
  if (!URL.canParse(databaseUrl) || !/^postgres(ql)?:$/.test(new URL(databaseUrl).protocol)) {
    throw new Error('DATABASE_URL must be the address of the database, like postgres://user:password@host:5432/name');
  }
  // Node reads an empty host as "listen on every network".
  if (env.HOST === '') throw new Error('HOST must not be empty. Leave it out to use 127.0.0.1.');
  const port = env.PORT ?? '3000';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error(`PORT must be a whole number from 1 to 65535, but it is "${port}".`);
  }
  return {
    databaseUrl,
    host: env.HOST ?? '127.0.0.1',
    port: Number(port),
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
