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
  });
}
