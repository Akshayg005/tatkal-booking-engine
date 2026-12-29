import { HOLD_SECONDS } from './bookings.ts';

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  logLevel: string;
  holdSeconds: number;
  paymentSecret: string;
}

/** Reads the settings once, at startup, so a bad setting stops the server before it takes requests. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = readDatabaseUrl(env, 'DATABASE_URL');
  // Node reads an empty host as "listen on every network".
  if (env.HOST === '') throw new Error('HOST must not be empty. Leave it out to use 127.0.0.1.');
  const paymentSecret = env.PAYMENT_SECRET ?? '';
  // Whoever guesses it can confirm bookings without paying. The message leaves the value out.
  if (paymentSecret.length < 16) throw new Error('PAYMENT_SECRET must have at least 16 characters.');
  return {
    databaseUrl,
    host: env.HOST ?? '127.0.0.1',
    port: readNumber(env, 'PORT', 3000, 65_535),
    logLevel: env.LOG_LEVEL ?? 'info',
    holdSeconds: readNumber(env, 'HOLD_SECONDS', HOLD_SECONDS, 3600),
    paymentSecret,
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

export interface WorkerConfig {
  databaseUrl: string;
  outsideUrl: string;
}

/** The settings of the worker. */
export function readWorkerConfig(env: NodeJS.ProcessEnv): WorkerConfig {
  const outsideUrl = env.OUTSIDE_URL ?? '';
  if (!/^https?:$/.test(URL.parse(outsideUrl)?.protocol ?? '')) {
    throw new Error('OUTSIDE_URL must be the http address of the programs that receive messages and refunds.');
  }
  return { databaseUrl: readDatabaseUrl(env, 'DATABASE_URL'), outsideUrl };
}

function readNumber(env: NodeJS.ProcessEnv, name: string, normal: number, highest: number): number {
  const text = env[name] ?? String(normal);
  if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > highest) {
    throw new Error(`${name} must be a whole number from 1 to ${highest}, but it is "${text}".`);
  }
  return Number(text);
}

function readDatabaseUrl(env: NodeJS.ProcessEnv, name: string): string {
  const url = env[name] ?? '';
  // The message leaves the value out, because it contains the password.
  if (!URL.canParse(url) || !/^postgres(ql)?:$/.test(new URL(url).protocol)) {
    throw new Error(`${name} must be the address of the database, like postgres://user:password@host:5432/name`);
  }
  return url;
}
