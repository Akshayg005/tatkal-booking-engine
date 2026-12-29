import { Pool } from 'pg';

/** A set of open database connections that requests share. */
export function createPool(databaseUrl: string): Pool {
  return new Pool({
    connectionString: databaseUrl,
    // Starting points. Gate 4 decides the real pool size and limits from measurements.
    max: 10,
    connectionTimeoutMillis: 2000, // The default waits forever.
    statement_timeout: 2000, // PostgreSQL gives up on a slow query...
    query_timeout: 2500, // ...and we stop waiting if PostgreSQL itself has gone quiet.
    // A transaction that we forgot keeps its locks. PostgreSQL then closes the connection, so never give it back to the pool: release(true).
    idle_in_transaction_session_timeout: 5000,
  });
}

/** An "error" event that nobody listens to stops the whole process, so listen on every connection. */
export function surviveLostConnections(pool: Pool, tell: (reason: string) => void): void {
  pool.on('connect', (client) => {
    client.on('error', (error) => tell(error.message));
  });
  // The pool repeats the error for idle connections. It was told above.
  pool.on('error', () => undefined);
}
