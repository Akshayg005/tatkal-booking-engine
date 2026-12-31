import type { preHandlerHookHandler } from 'fastify';
import { Pool, type PoolClient, type PoolConfig } from 'pg';

const OPENING = 2_500; // Milliseconds until opening a new connection has failed. Short enough for a clean shutdown.

/** Too much is going on. The request can be sent again as it is. */
export class Busy extends Error {}

/** True if PostgreSQL ended a statement because it took longer than its limit (57014), or waited longer than its limit for a lock (55P03). Then nothing of it was saved. */
export const isTooSlow = (error: unknown): boolean => ['57014', '55P03'].includes((error as { code?: string } | null | undefined)?.code ?? '');

type Callback = (error: Error | undefined, client: PoolClient | undefined, done: (release?: Error | boolean) => void) => void;

/**
 * A pool in which a request may wait for a connection for a shorter time than it takes to open one. pg has a single limit for both. With a short one, a server
 * in a flood breaks off every connection just before it is open, and ends up with none (SEC-045). Here only the request gives up, and the next one gets the connection.
 */
export class ImpatientPool extends Pool {
  readonly #wait: number;
  #waiting = 0;

  constructor(options: PoolConfig, wait: number) {
    super({ ...options, connectionTimeoutMillis: OPENING });
    this.#wait = wait;
  }

  /** Requests that wait right now. pg's own waitingCount also has those that gave up. */
  get waiting(): number {
    return this.#waiting;
  }

  override connect(): Promise<PoolClient>;
  override connect(callback: Callback): void; // pg's own query() uses this one.
  override connect(callback?: Callback): Promise<PoolClient> | undefined {
    const connected = this.#connect();
    if (!callback) return connected;
    connected.then((client) => callback(undefined, client, client.release.bind(client)), (error: Error) => callback(error, undefined, () => undefined));
    return undefined;
  }

  #connect(): Promise<PoolClient> {
    return new Promise((resolve, reject) => {
      let waits = true;
      const stop = () => { waits = false; this.#waiting -= 1; clearTimeout(timer); };
      const timer = setTimeout(() => { stop(); reject(new Busy()); }, this.#wait);
      this.#waiting += 1;
      super.connect().then(
        (client) => { if (waits) { stop(); resolve(client); } else client.release(); },
        (error: Error) => { if (waits) { stop(); reject(error); } },
      );
    });
  }
}

interface Limits {
  max?: number; // Connections.
  wait?: number; // Milliseconds until a request gives up waiting for a free connection.
  statement?: number; // Milliseconds until PostgreSQL gives up on a slow query.
  lock?: number; // Milliseconds that a query may wait for somebody else's unfinished change. Without it, only the limit above counts.
}

/** A set of open database connections that requests share. */
export function createPool(databaseUrl: string, { max = 10, wait = 2_000, statement = 2_000, lock }: Limits = {}): ImpatientPool {
  return new ImpatientPool({
    connectionString: databaseUrl,
    max,
    idleTimeoutMillis: 0, // Never close a connection because nobody needs it right now. See keepOpen().
    statement_timeout: statement,
    query_timeout: statement + 500, // We stop waiting if PostgreSQL itself has gone quiet.
    ...(lock !== undefined && { lock_timeout: lock }),
    // A transaction that we forgot keeps its locks. PostgreSQL then closes the connection, so never give it back to the pool: release(true).
    idle_in_transaction_session_timeout: 5_000,
  }, wait);
}

/** Connections of their own for each kind of work, so that none can starve the others (0024). */
export interface Pools {
  sales: ImpatientPool; // Finding and holding a berth.
  joining: ImpatientPool; // Joining the waitlist, which waits for the turn (0020).
  buyers: ImpatientPool; // Reading and cancelling.
  payments: ImpatientPool;
  health: ImpatientPool;
  memory: ImpatientPool; // Keeping "sold out" fresh, and looking for the key of whoever is about to hear it (0023).
  queue: ImpatientPool; // Saving the numbers of the waiting room (0022). A slow save must not hold up /health, nor the other way around.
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
    // One of them may be searching for a while, once a second. The others look for keys.
    memory: createPool(databaseUrl, { max: 3, wait: 500, statement: 1_000 }),
    queue: createPool(databaseUrl, { max: 1, wait: 500, statement: 500 }),
  };
}

/**
 * Opens all connections, and then once a second those that were lost meanwhile. Otherwise the first requests of a rush would have to wait
 * for that (SEC-045). Never fails, so the server also starts without a database.
 */
export async function keepOpen(pools: Pools): Promise<void> {
  const openMissing = () => Promise.all((Object.values(pools) as Pool[]).map(async (pool) => {
    const missing = pool.options.max - pool.totalCount;
    if (missing === 0) return;
    // The pool hands out its idle connections first, so ask for these as well. All of them go back at once.
    await Promise.all(Array.from({ length: pool.idleCount + missing }, () => pool.connect().then((client) => client.release(), () => undefined)));
  }));
  await openMissing();
  setInterval(() => void openMissing(), 1_000).unref();
}

/** Refuses a request at once if this many are waiting for a connection already. Joining them would only make everybody wait longer. */
export function refuseWhenBusy(pool: ImpatientPool, most = 50): preHandlerHookHandler {
  return (_request, _reply, done) => {
    done(isCrowded(pool, most) ? new Busy() : undefined);
  };
}
export const isCrowded = (pool: ImpatientPool, most = 50): boolean => pool.waiting >= most;

/** An "error" event that nobody listens to stops the whole process, so listen on every connection. */
export function surviveLostConnections(pool: Pool, tell: (reason: string) => void): void {
  pool.on('connect', (client) => {
    client.on('error', (error) => tell(error.message));
  });
  // The pool repeats the error for idle connections. It was told above.
  pool.on('error', () => undefined);
}
