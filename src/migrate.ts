import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';

const FOLDER = path.join(import.meta.dirname, '../migrations');
const LOCK = 20_261_223; // Any fixed number, as long as every runner uses the same one.

interface Migration {
  name: string;
  checksum: string;
  sql: string;
}

/**
 * Brings the tables up to date, and sets the password of the limited user that the server logs in as.
 * Everything happens in one transaction: either all new files are applied, or nothing changes.
 * Returns the names of the files it applied.
 */
export async function migrate(ownerUrl: string, appPassword: string, folder = FOLDER): Promise<string[]> {
  const migrations = await readMigrations(folder);
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK]); // A second runner waits here.
    await setAppPassword(client, appPassword);
    await client.query(`CREATE TABLE IF NOT EXISTS migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = await client.query<Migration>('SELECT name, checksum FROM migrations ORDER BY name');
    applied.rows.forEach((old, i) => {
      if (migrations[i]?.name !== old.name || migrations[i].checksum !== old.checksum) {
        throw new Error(`migration ${old.name} was already applied, so it must not be edited, removed or preceded by a new one`);
      }
    });

    const fresh = migrations.slice(applied.rows.length);
    for (const { name, checksum, sql } of fresh) {
      await client.query(sql);
      await client.query('INSERT INTO migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
    }
    await client.query('COMMIT');
    return fresh.map(({ name }) => name);
  } finally {
    await client.end(); // Without a COMMIT, PostgreSQL undoes everything.
  }
}

async function readMigrations(folder: string): Promise<Migration[]> {
  const names = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();
  return Promise.all(names.map(async (name) => {
    const sql = await readFile(path.join(folder, name), 'utf8');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
}

/** Users belong to the whole PostgreSQL server, not to one database, so this one may exist already. */
async function setAppPassword(client: Client, password: string): Promise<void> {
  const found = await client.query("SELECT FROM pg_roles WHERE rolname = 'booking_app'");
  if (found.rowCount === 0) await client.query('CREATE ROLE booking_app');
  // This statement cannot take query parameters.
  await client.query(`ALTER ROLE booking_app LOGIN PASSWORD ${client.escapeLiteral(password)}`);
}
