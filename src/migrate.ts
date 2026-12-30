import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';

export const MIGRATIONS = path.join(import.meta.dirname, '../migrations'); // The folder.
const LOCK = 20_261_223; // Any fixed number, as long as every runner uses the same one.

/** The database users with few rights, and what they log in with. */
export type Passwords = Record<'booking_app' | 'booking_worker', string>;

interface Migration {
  name: string;
  checksum: string;
  sql: string;
}

/**
 * Brings the tables up to date, and prepares the limited users that the server and the worker log in as.
 * Either all new files are applied, or none of them. Returns the names of the files it applied.
 */
export async function migrate(
  ownerUrl: string, passwords: Passwords, folder = MIGRATIONS, lockTimeout = 30_000,
): Promise<string[]> {
  const migrations = await readMigrations(folder);
  // Users belong to the whole PostgreSQL server, not to one database. Locks do not, so runners for different
  // databases take this one in a database that they all share.
  const shared = new URL(ownerUrl);
  const database = decodeURIComponent(shared.pathname.slice(1));
  shared.pathname = '/postgres';
  await underLock(shared.href, lockTimeout, (client) => prepareUsers(client, passwords, database));
  return underLock(ownerUrl, lockTimeout, (client) => applyNewFiles(client, migrations));
}

/**
 * Does the work in one transaction, while other runners on the same database wait for their turn. Without a time
 * limit, anyone who keeps the lock could stop every new version from starting, and nothing would say why.
 */
async function underLock<T>(databaseUrl: string, lockTimeout: number, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: databaseUrl, lock_timeout: lockTimeout });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } finally {
    await client.end(); // Without a COMMIT, PostgreSQL undoes everything.
  }
}

async function applyNewFiles(client: Client, migrations: Migration[]): Promise<string[]> {
  await client.query(`CREATE TABLE IF NOT EXISTS migrations (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  // COLLATE "C" sorts the way JavaScript does. Other orders treat "-" differently.
  const applied = await client.query<Migration>('SELECT name, checksum FROM migrations ORDER BY name COLLATE "C"');
  applied.rows.forEach((old, i) => {
    if (migrations[i]?.name !== old.name || migrations[i].checksum !== old.checksum) {
      throw new Error(`migration ${old.name} was already applied, so it must not be edited, removed or preceded by a new one`);
    }
  });

  // Inside a function, PostgreSQL refuses COMMIT. A file with a COMMIT of its own would otherwise end our
  // transaction, and a later mistake could leave the tables half changed.
  await client.query(`CREATE FUNCTION pg_temp.run(file text) RETURNS void
    LANGUAGE plpgsql AS $$ BEGIN EXECUTE file; END $$`);
  const fresh = migrations.slice(applied.rows.length);
  for (const { name, checksum, sql } of fresh) {
    try {
      await client.query('SELECT pg_temp.run($1)', [sql]);
      // So that a SET in one file does not change what the next file does. RESET ALL leaves out SET ROLE.
      await client.query('RESET ALL; RESET SESSION AUTHORIZATION; RESET ROLE');
    } catch (error) {
      // PostgreSQL's own message can repeat a passenger's data, so it stays in the cause.
      throw new Error(`migration ${name} failed`, { cause: error });
    }
    await client.query('INSERT INTO migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
  }
  return fresh.map(({ name }) => name);
}

export async function readMigrationNames(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();
}

async function readMigrations(folder: string): Promise<Migration[]> {
  return Promise.all((await readMigrationNames(folder)).map(async (name) => {
    const sql = await readFile(path.join(folder, name), 'utf8');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
}

/**
 * Sets the passwords, and removes the settings that a user has stored for itself. PostgreSQL allows everybody to do that, so an intruder could leave
 * one behind that makes every booking fail, even after the password has changed (SEC-044).
 */
async function prepareUsers(client: Client, passwords: Passwords, database: string): Promise<void> {
  for (const [user, password] of Object.entries(passwords)) {
    const found = await client.query('SELECT FROM pg_roles WHERE rolname = $1', [user]);
    // These statements cannot take query parameters.
    if (found.rowCount === 0) await client.query(`CREATE ROLE ${client.escapeIdentifier(user)}`);
    await client.query(`ALTER ROLE ${client.escapeIdentifier(user)} LOGIN PASSWORD ${client.escapeLiteral(password)}`);
    await client.query(`ALTER ROLE ${client.escapeIdentifier(user)} RESET ALL`);
    await client.query(`ALTER ROLE ${client.escapeIdentifier(user)} IN DATABASE ${client.escapeIdentifier(database)} RESET ALL`);
  }
}
