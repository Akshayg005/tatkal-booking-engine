// Five ways to handle a race for a berth (0013). Each one replaces a single try of book(), so all of them share its
// journey lookup, its key, its retries and its time limit. To be fair, each way is written in the fastest shape that we
// found for it. Mostly that means one trip to the database for each try: more trips cost time, and hold locks for longer.
import type { ClientBase, Pool } from 'pg';
import { tryToBook } from '../src/bookings.ts';

type Try = typeof tryToBook;
type Database = Pool | ClientBase;

interface Strategy {
  tryOnce: Try;
  /** SQL that its database needs before the race. */
  setup?: string;
}

/** What the server does: look, book, and look again if the rule in the database refuses. */
const rule: Strategy = { tryOnce: tryToBook };

/** Buyers of one train on one day take turns. They look only once it is their turn, so what they see is up to date. */
const runLock: Strategy = {
  // Each statement in this function sees everything that was saved before it started, so the look comes after the wait.
  // The lock is only in memory, and ends with the transaction. A lock on the row of the run is also written to the disk,
  // which even "sold out" would wait for. EXECUTE makes a new plan every time, as the other ways do.
  setup: `
    CREATE FUNCTION book_in_turn(booking text, run integer, train text, class text, from_stop integer, to_stop integer,
      passenger text, key uuid, random boolean, hold_seconds double precision) RETURNS json LANGUAGE plpgsql AS $$
    DECLARE
      answer record;
    BEGIN
      PERFORM pg_advisory_xact_lock(run);
      EXECUTE booking INTO answer USING run, train, class, from_stop, to_stop, passenger, key, random, hold_seconds;
      RETURN to_json(answer);
    END $$`,
  tryOnce: (database, ...rest) => tryToBook(sendingWith(async (sql, values) => {
    const { rows } = await database.query<{ answer: unknown }>(
      'SELECT book_in_turn($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) AS answer', [sql, ...values]);
    return { rows: rows.map(({ answer }) => answer) };
  }), ...rest),
};

/**
 * Locks the berth it picks, and passes over berths that others have locked. Not safe without the rule in the database: a buyer can
 * get the lock just after a sale that their look, a moment earlier, did not see.
 */
const berthLock: Strategy = {
  // It remembers what the look found before any lock. Others may have locked every free berth, and not get them in the
  // end, so finding nothing to lock does not mean "sold out".
  tryOnce: (database, ...rest) => tryToBook(changed(database, [
    ['free AS (', 'seen_free AS ('],
    ['ORDER BY CASE WHEN $8 THEN random() END, b.coach, b.number\n      LIMIT 1', `), free AS (
      SELECT b.id
      FROM seen_free JOIN berths b USING (id)
      ORDER BY CASE WHEN $8 THEN random() END, b.coach, b.number
      LIMIT 1 FOR NO KEY UPDATE OF b SKIP LOCKED`],
    ['EXISTS (SELECT FROM free) AS', 'EXISTS (SELECT FROM seen_free) AS'],
  ]), ...rest),
};

/** Books only if nobody else has booked on this run since we looked. Every booking raises the run's version number. */
const version: Strategy = {
  setup: 'ALTER TABLE runs ADD COLUMN version integer NOT NULL DEFAULT 0',
  // The UPDATE waits for a buyer who is booking right now, and then compares the new number with the one we saw.
  tryOnce: (database, ...rest) => tryToBook(changed(database, [
    ['      FROM free\n', '      FROM free, unchanged\n'],
    ['), new AS (', `), seen AS MATERIALIZED (
      SELECT version FROM runs WHERE id = $1
    ), unchanged AS (
      UPDATE runs SET version = runs.version + 1 FROM seen
      WHERE runs.id = $1 AND runs.version = seen.version AND EXISTS (SELECT FROM free)
      RETURNING runs.id
    ), new AS (`],
  ]), ...rest),
};

/** PostgreSQL undoes a transaction if the result could not have come from running them one after the other. */
const serializable: Strategy = {
  // Three trips. In one trip (with default_transaction_isolation) it was half as fast: more of these transactions ran at
  // the same moment, and they waited for each other in PostgreSQL's own bookkeeping.
  tryOnce: async (database, ...rest) => {
    const client = await (database as Pool).connect();
    let committing = false;
    let over = false; // A connection that may still be in a transaction must not go back to the pool.
    try {
      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      const result = await tryToBook(client, ...rest);
      committing = true;
      await client.query('COMMIT');
      over = true;
      return result;
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : '';
      if (code !== '40001' && code !== '40P01') throw error;
      // Undone, or ended because of a deadlock. After a refused COMMIT, the transaction is over already.
      if (!committing) await client.query('ROLLBACK');
      over = true;
      return 'just_sold';
    } finally {
      client.release(!over);
    }
  },
};

export const strategies = {
  rule, 'run-lock': runLock, 'berth-lock': berthLock, version, serializable,
} satisfies Record<string, Strategy>;

/** The same database, but with pieces of the booking statement replaced, one after the other. */
function changed(database: Database, pieces: [from: string, to: string][]): Database {
  return sendingWith((sql, values) => {
    let statement = sql;
    for (const [from, to] of pieces) {
      if (statement.split(from).length !== 2) throw new Error(`the booking statement must contain this exactly once: ${from}`);
      statement = statement.replace(from, () => to);
    }
    return database.query(statement, values);
  });
}

/** A database that does something else with the booking statement than just sending it. */
function sendingWith(query: (sql: string, values: unknown[]) => Promise<{ rows: unknown[] }>): Database {
  return { query } as unknown as Database;
}
