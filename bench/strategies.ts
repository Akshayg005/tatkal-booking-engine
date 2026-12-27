// The ways to handle a race that were not chosen (0013). Each one replaces a single try of book(), so all of them share
// its journey lookup, its key, its retries and its time limit.
import type { ClientBase, Pool, PoolClient } from 'pg';
import { tryToBook } from '../src/bookings.ts';

type Try = typeof tryToBook;
type Database = Pool | ClientBase;

/** What the server does: look, book, and look again if the rule in the database refuses. */
const rule: Try = tryToBook;

/** Buyers of one train on one day take turns. They look only once it is their turn, so what they see is up to date. */
const runLock: Try = (database, journey, ...rest) => inTransaction(database, 'BEGIN', async (client) => {
  // This lock does not block the check that a new booking belongs to an existing run (a foreign key).
  await client.query('SELECT FROM runs WHERE id = $1 FOR NO KEY UPDATE', [journey.runId]);
  return tryToBook(client, journey, ...rest);
});

/** Locks the berth it picks, and passes over berths that others have locked. */
const berthLock: Try = async (database, journey, wanted, ...rest) => {
  const result = await tryToBook(changed(database, 'LIMIT 1', 'LIMIT 1 FOR NO KEY UPDATE OF b SKIP LOCKED'), journey, wanted, ...rest);
  if (result !== 'sold_out') return result;
  // Nothing found may also mean that others have locked every free berth, and they may not get them in the end.
  const { rowCount } = await database.query(`
    SELECT FROM berths b WHERE b.train_number = $2 AND b.class = $3 AND NOT EXISTS (
      SELECT FROM bookings k
      WHERE k.run_id = $1 AND k.berth_id = b.id AND k.segments && int4range($4, $5) AND k.cancelled_at IS NULL
    ) LIMIT 1`, [journey.runId, wanted.train, wanted.class, journey.fromStop, journey.toStop]);
  return rowCount === 0 ? 'sold_out' : 'just_sold';
};

/** Books only if nobody else has booked on this run since we read its version number. */
const version: Try = async (database, journey, ...rest) => {
  const { rows } = await database.query<{ version: number }>('SELECT version FROM runs WHERE id = $1', [journey.runId]);
  const seen = Number(rows[0]?.version);
  return tryToBook(changed(changed(database,
    '), new AS (', `), unchanged AS (
      UPDATE runs SET version = version + 1 WHERE id = $1 AND version = ${seen} AND EXISTS (SELECT FROM free) RETURNING id
    ), new AS (`),
  'FROM free\n', 'FROM free, unchanged\n'), journey, ...rest);
};

/** PostgreSQL undoes a transaction if the result could not have come from running them one after the other. */
const serializable: Try = async (database, ...rest) => {
  try {
    return await inTransaction(database, 'BEGIN ISOLATION LEVEL SERIALIZABLE', (client) => tryToBook(client, ...rest));
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : '';
    if (code === '40001' || code === '40P01') return 'just_sold'; // Undone, or ended because of a deadlock.
    throw error;
  }
};

export const strategies = { rule, 'run-lock': runLock, 'berth-lock': berthLock, version, serializable };

async function inTransaction<T>(database: Database, begin: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await (database as Pool).connect();
  let broken = true; // A connection that may still be in a transaction must not go back to the pool.
  try {
    await client.query(begin);
    try {
      const result = await work(client);
      await client.query('COMMIT');
      broken = false;
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      broken = false;
      throw error;
    }
  } finally {
    client.release(broken);
  }
}

/** The same database, but with one piece of the booking statement replaced. */
function changed(database: Database, from: string, to: string): Database {
  const query = (sql: string, values: unknown[]) => {
    if (sql.split(from).length !== 2) throw new Error(`the booking statement must contain this exactly once: ${from}`);
    return database.query(sql.replace(from, () => to), values);
  };
  return { query } as unknown as Database;
}
