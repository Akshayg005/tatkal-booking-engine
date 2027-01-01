import { readAllowedHosts } from './allowed-hosts.ts';
import { HOLD_SECONDS } from './bookings.ts';
import type { Outside } from './jobs.ts';
import type { Passwords } from './migrate.ts';
import type { QueueOptions } from './waiting-room.ts';

/** How many people the waiting room lets in per second, unless QUEUE_PER_SECOND says otherwise. Provisional, from the rushes measured for 0022. */
export const DOOR_PER_SECOND = 80;

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  logLevel: string;
  holdSeconds: number;
  paymentSecret: string;
  queue: QueueOptions;
  allowedHosts: string[];
}

/** Reads the settings once, at startup, so a bad setting stops the server before it takes requests. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = readDatabaseUrl(env, 'DATABASE_URL');
  // Node reads an empty host as "listen on every network".
  if (env.HOST === '') throw new Error('HOST must not be empty. Leave it out to use 127.0.0.1.');
  const paymentSecret = env.PAYMENT_SECRET ?? '';
  // Whoever guesses it can confirm bookings without paying. The message leaves the value out.
  if (paymentSecret.length < 16) throw new Error('PAYMENT_SECRET must have at least 16 characters.');
  const queueSecret = env.QUEUE_SECRET ?? ''; // Whoever guesses it can jump the queue.
  if (queueSecret.length < 16 || queueSecret === paymentSecret) throw new Error('QUEUE_SECRET must have at least 16 characters, and must not be the PAYMENT_SECRET.');
  return {
    databaseUrl,
    host: env.HOST ?? '127.0.0.1',
    port: readNumber(env, 'PORT', 3000, 65_535),
    logLevel: env.LOG_LEVEL ?? 'info',
    holdSeconds: readNumber(env, 'HOLD_SECONDS', HOLD_SECONDS, 3600),
    paymentSecret,
    queue: { secret: queueSecret, perSecond: readNumber(env, 'QUEUE_PER_SECOND', DOOR_PER_SECOND, 100_000) },
    allowedHosts: readAllowedHosts(env),
  };
}

export interface SetupConfig {
  ownerDatabaseUrl: string;
  passwords: Passwords;
  demoData: boolean;
}

/** Settings for setup.ts, which prepares the database as its owner. */
export function readSetupConfig(env: NodeJS.ProcessEnv): SetupConfig {
  const passwords = { booking_app: env.APP_DATABASE_PASSWORD ?? '', booking_worker: env.WORKER_DATABASE_PASSWORD ?? '' };
  if (passwords.booking_app === '') throw new Error('APP_DATABASE_PASSWORD must be the password that the server will log in with');
  if (passwords.booking_worker === '') throw new Error('WORKER_DATABASE_PASSWORD must be the password that the worker will log in with');
  if (passwords.booking_app === passwords.booking_worker) throw new Error('The server and the worker must have different passwords.');
  return {
    ownerDatabaseUrl: readDatabaseUrl(env, 'OWNER_DATABASE_URL'),
    passwords,
    demoData: env.DEMO_DATA === 'yes',
  };
}

export interface WorkerConfig {
  databaseUrl: string;
  outside: Outside;
  healthFile: string | undefined;
}

/** The settings of the worker. */
export function readWorkerConfig(env: NodeJS.ProcessEnv): WorkerConfig {
  const url = URL.parse(env.OUTSIDE_URL ?? '');
  // Without https, everybody on the way can read who pays what. That is fine on this machine, or for a name without a dot, as Compose gives them.
  const near = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9_-]+)$/.test(url?.hostname ?? '');
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && near)) || url.username || url.password || url.search || url.hash) { // It could hold a password.
    throw new Error('OUTSIDE_URL must be the address of the programs that receive messages and refunds: https, or http on this machine, without a password, "?" or "#".');
  }
  const secret = env.OUTSIDE_SECRET ?? '';
  if (secret.length < 16) throw new Error('OUTSIDE_SECRET must have at least 16 characters, and must not be the PAYMENT_SECRET.');
  // Without the slash, "refunds" would replace the last part of the path.
  return { databaseUrl: readDatabaseUrl(env, 'DATABASE_URL'), outside: { url: `${url.origin}${url.pathname.replace(/\/*$/, '/')}`, secret }, healthFile: env.HEALTH_FILE };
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
