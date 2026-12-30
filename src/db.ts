import type { preHandlerHookHandler } from 'fastify';
import { Pool } from 'pg';

interface Limits {
  max?: number; // Connections.
  wait?: number; // Milliseconds until a request gives up waiting for a free connection. pg's own default waits forever.
  statement?: number; // Milliseconds until PostgreSQL gives up on a slow query.
  lock?: number; // Milliseconds that a query may wait for somebody else's unfinished change. Without it, only the limit above counts.
}

/** A set of open database connections that requests share. */
export function createPool(databaseUrl: string, { max = 10, wait = 2_000, statement = 2_000, lock }: Limits = {}): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max,
    connectionTimeoutMillis: wait,
    statement_timeout: statement,
    query_timeout: statement + 500, // We stop waiting if PostgreSQL itself has gone quiet.
    ...(lock !== undefined && { lock_timeout: lock }),
    // A transaction that we forgot keeps its locks. PostgreSQL then closes the connection, so never give it back to the pool: release(true).
    idle_in_transaction_session_timeout: 5_000,
  });
}

/** Connections of their own for each kind of work, so that none can starve the others (0024). */
export interface Pools {
  sales: Pool; // Finding and holding a berth.
  joining: Pool; // Joining the waitlist, which waits for the turn (0020).
  buyers: Pool; // Reading and cancelling.
  payments: Pool;
  health: Pool;
  queue: Pool; // Saving the numbers of the waiting room (0022). A slow save must not hold up /health, nor the other way around.
}

/** The sizes are starting points. The measurements of Gate 4 decide. */
export function createPools(databaseUrl: string): Pools {
  return {
    // A sale that waits for another one tries a different berth instead. Those who cancel or join a line have to wait for their turn, so they have no such limit.
    sales: createPool(databaseUrl, { max: 8, wait: 500, statement: 1_000, lock: 200 }),
    // Everybody who joins the same line waits for the same turn. More connections would only wait together, and people who read or cancel must not wait with them (SEC-042).
    joining: createPool(databaseUrl, { max: 2, wait: 500 }),
    buyers: createPool(databaseUrl, { max: 4, wait: 500 }),
    payments: createPool(databaseUrl, { max: 3 }),
    health: createPool(databaseUrl, { max: 1 }),
    queue: createPool(databaseUrl, { max: 1, wait: 500, statement: 500 }),
  };
}

/** Too much is going on. The request can be sent again as it is. */
export class Busy extends Error {}

// What pg says when no connection became free in time, and when a new one could not be opened in time.
const NO_CONNECTION = ['timeout exceeded when trying to connect', 'Connection terminated due to connection timeout'];

/** True if a request got no turn, as opposed to a database that refuses us or that fails. Nothing was done, so the request can be sent again. */
export function isBusy(error: unknown): boolean {
  return error instanceof Busy || (error instanceof Error && NO_CONNECTION.includes(error.message));
}

/** Refuses a request at once if this many are waiting for a connection already. Joining them would only make everybody wait longer. */
export function refuseWhenBusy(pool: Pool, most = 50): preHandlerHookHandler {
  return (_request, _reply, done) => {
    done(pool.waitingCount >= most ? new Busy() : undefined);
  };
}

/** An "error" event that nobody listens to stops the whole process, so listen on every connection. */
export function surviveLostConnections(pool: Pool, tell: (reason: string) => void): void {
  pool.on('connect', (client) => {
    client.on('error', (error) => tell(error.message));
  });
  // The pool repeats the error for idle connections. It was told above.
  pool.on('error', () => undefined);
}
