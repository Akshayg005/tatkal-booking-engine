import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';
import { MIGRATIONS, readMigrationNames } from './migrate.ts';

/**
 * Looks whether the database has every migration that this version came with, and calls "stop" with a message if not. On older tables, this version
 * could do harm without any error: for example, it leaves it to the database to write down refunds (SEC-039). Newer tables are fine, so that the next
 * version's migrations can run first. If the database does not answer yet, nothing can be done with it either, so this goes on looking in the background.
 */
export async function stopOnOldTables(pool: Pool, stop: (reason: string) => void, folder = MIGRATIONS): Promise<void> {
  const needed = await readMigrationNames(folder);
  const looked = async () => {
    const missing = await findMissing(pool, needed).catch(() => undefined);
    if (missing && missing.length > 0) stop(`the database lacks ${missing.join(', ')}. Run src/setup.ts first.`);
    return missing !== undefined;
  };
  if (await looked()) return;
  void (async () => {
    do await sleep(1_000, undefined, { ref: false }); while (!await looked());
  })();
}

async function findMissing(pool: Pool, needed: string[]): Promise<string[]> {
  try {
    const { rows } = await pool.query<{ name: string }>('SELECT name FROM migrations');
    return needed.filter((name) => !rows.some((row) => row.name === name));
  } catch (error) {
    // No such table, or no right to read it, which came with 0011: the tables are older than that.
    if (['42P01', '42501'].includes((error as { code?: string }).code ?? '')) return needed.slice(-1);
    throw error;
  }
}
