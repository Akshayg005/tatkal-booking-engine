export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  logLevel: string;
}

/** Reads the settings once, at startup, so a bad setting stops the server before it takes requests. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = readDatabaseUrl(env, 'DATABASE_URL');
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

export interface SetupConfig {
  ownerDatabaseUrl: string;
  appPassword: string;
  demoData: boolean;
}

/** Settings for setup.ts, which prepares the database as its owner. */
export function readSetupConfig(env: NodeJS.ProcessEnv): SetupConfig {
  const appPassword = env.APP_DATABASE_PASSWORD ?? '';
  if (appPassword === '') throw new Error('APP_DATABASE_PASSWORD must be the password that the server will log in with');
  return {
    ownerDatabaseUrl: readDatabaseUrl(env, 'OWNER_DATABASE_URL'),
    appPassword,
    demoData: env.DEMO_DATA === 'yes',
  };
}

function readDatabaseUrl(env: NodeJS.ProcessEnv, name: string): string {
  const url = env[name] ?? '';
  // The message leaves the value out, because it contains the password.
  if (!URL.canParse(url) || !/^postgres(ql)?:$/.test(new URL(url).protocol)) {
    throw new Error(`${name} must be the address of the database, like postgres://user:password@host:5432/name`);
  }
  return url;
}
