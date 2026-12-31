import type { ClientBase, Pool } from 'pg';
import { Busy, isTooSlow } from './db.ts';

const RETRY_FOR = 1000; // Milliseconds. No new try starts later than this.
// A shutdown cuts off whatever takes 5 seconds (SEC-013). So no step starts that could end later: 4.9 seconds, minus the longest time that the limits in db.ts allow it.
const LAST_START = { sales: 2_900, joining: 1_900 };
export const HOLD_SECONDS = 300; // How long a buyer has to pay, unless the settings say otherwise (0016).

export interface NewBooking {
  train: string;
  date: string;
  class: string;
  from: string;
  to: string;
  passengerName: string;
  /** If the train is sold out, wait in line for a berth (0020). */
  waitlist?: boolean;
}

/** What the outside world may know about a booking. It leaves out the passenger's name. */
export interface Booking {
  id: string;
  status: 'waiting' | 'held' | 'confirmed' | 'cancelled' | 'expired';
  train: string;
  date: string;
  from: string;
  to: string;
  class: string;
  /** Both are missing while the booking waits, and if it was cancelled while it waited. */
  coach?: string;
  berth?: number;
  /** What the whole journey costs. Only bookings from before Gate 3 have no price. */
  farePaise?: number;
  /** The hold ends at this moment unless it is paid by then. Only a hold has it. If it is in the past, the outcome is not known yet. */
  holdExpiresAt?: string;
}

interface BookOptions {
  holdSeconds?: number | undefined;
  line?: Pool;
  tryOnce?: typeof tryToBook;
  foundNothing?: ((journey: Journey, startedAt: number) => void) | undefined;
}

export type BookingRefusal = 'no_such_train' | 'no_such_journey' | 'sold_out' | 'just_sold' | 'key_reused';

// Dates leave PostgreSQL as text, because pg would turn them into a moment in the server's own time zone.
// The query around it must define a part named "booking" first. The status is what the row says, never what the clock suggests: a payment
// may have come in time and still be on its way to the disk, and nobody may see "expired" and later "confirmed" (0016).
const DESCRIBE_BOOKING = `
  SELECT k.id, k.status, k.train_number AS train, to_char(r.departs_on, 'YYYY-MM-DD') AS date,
    f.station AS "from", t.station AS "to", k.class, b.coach, b.number AS berth,
    k.fare_paise AS "farePaise", CASE WHEN k.status = 'held'
      THEN to_char(k.hold_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS "holdExpiresAt"
  FROM booking k
  JOIN runs r ON r.id = k.run_id
  LEFT JOIN berths b ON b.id = k.berth_id
  JOIN stops f ON f.train_number = k.train_number AND f.position = k.from_stop
  JOIN stops t ON t.train_number = k.train_number AND t.position = k.to_stop`;

/**
 * The bookings k that keep a berth on a run. The value is a piece of SQL. A sale and the memory for "sold out" (0023) share this, so that they cannot disagree.
 * The CASE says nothing new. It is the key of the index taken_by_run, from which PostgreSQL knows how many berths are taken on this run (migration 0016).
 */
export const TAKEN = (run: string): string => `
        FROM bookings k
        WHERE k.run_id = ${run} AND CASE WHEN k.status IN ('held', 'confirmed') THEN k.run_id END = ${run}
          AND k.status IN ('held', 'confirmed') AND k.berth_id IS NOT NULL`;

/**
 * The berths b that are free for a whole journey. The values are pieces of SQL.
 * NOT IN makes one list of the taken berths and looks each berth up in it. With NOT EXISTS, PostgreSQL compared every berth with every booking when it had last counted
 * the table before the sale (0024). One NULL in the list would make every berth look taken.
 */
const FREE_BERTHS = (journey: { run: string; train: string; class: string; from: string; to: string }): string => `
      FROM berths b
      WHERE b.train_number = ${journey.train} AND b.class = ${journey.class} AND b.id NOT IN (
        SELECT k.berth_id ${TAKEN(journey.run)} AND k.segments && int4range(${journey.from}, ${journey.to})
      )`;

/**
 * Holds a berth that is free for the whole journey: the first one, or a random one after losing a race for it (0014).
 * The buyer now has holdSeconds to pay.
 * If no berth is free and the buyer wants to wait, they join the waitlist (0020).
 * A key that already has a booking gives that booking again, so sending a request twice never books twice (I3).
 * "line" has the connections for joining the waitlist, which can take longer (0024).
 * "foundNothing" hears of every search that found no free berth, and when it started.
 * Only the benchmark passes tryOnce, to compare other ways to handle the race.
 */
export async function book(
  pool: Pool, wanted: NewBooking, key: string, { holdSeconds = HOLD_SECONDS, line = pool, tryOnce = tryToBook, foundNothing }: BookOptions = {},
): Promise<Booking | BookingRefusal> {
  const start = performance.now();
  const checkTime = (kind: keyof typeof LAST_START) => {
    if (performance.now() - start > LAST_START[kind]) throw new Busy();
  };
  const attempt = async (choice: 'first' | 'random') => {
    checkTime('sales');
    const client = await pool.connect();
    let broken: Error | undefined;
    try {
      const startedAt = performance.now();
      const answer = await tryOnce(client, journey as Journey, wanted, key, choice, holdSeconds);
      if (answer === 'sold_out') foundNothing?.(journey as Journey, startedAt);
      return answer;
    } catch (error) {
      // Somebody else's sale of this berth, or a copy of this request, takes too long. Nothing was saved, so this is a lost race like any other.
      if ((error as { code?: string }).code === '55P03') return 'just_sold';
      broken = error as Error;
      throw error;
    } finally {
      client.release(broken); // Keeps the connection after a lost race. pool.query() would close it after every error, and open a new one when time is shortest.
    }
  };
  const journey = await findJourney(pool, wanted);
  if (typeof journey === 'string') return journey;
  let deadline = performance.now() + RETRY_FOR; // Only now, because findJourney may have waited for a free connection.
  let result = await attempt('first');
  while (performance.now() < deadline) {
    if (result === 'just_sold') result = await attempt('random');
    else if (result === 'sold_out' && wanted.waitlist) {
      checkTime('joining');
      const answer = await joinLine(line, journey, wanted, key);
      // Without a place in line, a berth has become free. Joining may have used up the time, and others want that berth too, so there is time for several tries
      // again. checkTime() still ends everything in good time.
      if (!answer) deadline = performance.now() + RETRY_FOR;
      result = answer ?? await attempt('random');
    } else break;
  }
  if (result === 'sold_out' && wanted.waitlist) result = 'just_sold'; // They would have waited, so tell them to try again.
  // The faster buyer may have been a copy of this very request. Then this last try finds its booking, and books nothing.
  if (result === 'just_sold') {
    checkTime('sales');
    if (await hasBooking(pool, key)) result = await attempt('random');
  }
  return result;
}

/** One look and one try. "just_sold" means that a berth was free when we looked, but not when we booked. */
export async function tryToBook(
  database: ClientBase, journey: Journey, wanted: NewBooking, key: string, choice: 'first' | 'random', holdSeconds: number,
): Promise<Booking | BookingRefusal> {
  const { rows } = await database.query<Partial<Row> & { reused: boolean; sawFreeBerth: boolean }>(`
    WITH earlier AS (
      SELECT * FROM bookings WHERE idempotency_key = $7
    ), free AS (
      SELECT b.id ${FREE_BERTHS({ run: '$1', train: '$2', class: '$3', from: '$4', to: '$5' })}
      ORDER BY CASE WHEN $8 THEN random() END, b.coach, b.number
      LIMIT 1
    ), new AS (
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
      SELECT $2, $1, free.id, $4, $5, $6, $7, 'held', now() + make_interval(secs => $9)
      FROM free
      WHERE NOT EXISTS (SELECT FROM earlier) -- A repeat must not wait for the sale of a berth that it does not need.
      -- Somebody may be taking the same berth, or using the same key, right now. Then PostgreSQL waits for them, and leaves
      -- ours out if theirs was saved: the database has the last word (I1, I3).
      ON CONFLICT DO NOTHING
      RETURNING *
    ), booking AS (
      SELECT * FROM earlier UNION ALL SELECT * FROM new
    )
    SELECT described.*, EXISTS (SELECT FROM free) AS "sawFreeBerth", EXISTS (
      SELECT FROM earlier e WHERE (e.run_id, e.class, e.from_stop, e.to_stop, e.passenger_name) <> ($1, $3, $4, $5, $6)
    ) AS reused
    -- one_row makes sure that there is an answer even if there is no booking to describe.
    FROM (SELECT) one_row LEFT JOIN (${DESCRIBE_BOOKING}) described ON true`,
  [journey.runId, wanted.train, wanted.class, journey.fromStop, journey.toStop, wanted.passengerName, key, choice === 'random', holdSeconds]);
  const [row] = rows;
  if (!row) throw new Error('the query always answers with one row');
  const { reused, sawFreeBerth, ...booking } = row;
  if (reused) return 'key_reused';
  if (isFound(booking)) return withoutGaps(booking);
  return sawFreeBerth ? 'just_sold' : 'sold_out';
}

/** Joins the waitlist. Gives nothing if a berth has become free in the meantime, or if a copy of this request was faster. */
async function joinLine(pool: Pool, journey: Journey, wanted: NewBooking, key: string): Promise<Booking | undefined> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    const { rows } = await client.query<Row>(`
      WITH booking AS (
        -- The database gives out the place in line, and leaves this row out if a berth is free.
        INSERT INTO bookings (train_number, run_id, class, from_stop, to_stop, passenger_name, idempotency_key, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'waiting') ON CONFLICT DO NOTHING RETURNING *
      ) ${DESCRIBE_BOOKING}`, [wanted.train, journey.runId, wanted.class, journey.fromStop, journey.toStop, wanted.passengerName, key]);
    return rows[0] && withoutGaps(rows[0]);
  } catch (error) {
    if (!isTooSlow(error)) broken = error as Error; // Whoever waited too long for their turn leaves the connection as it was (0024).
    throw error;
  } finally {
    client.release(broken);
  }
}

async function hasBooking(pool: Pool, key: string): Promise<boolean> {
  return (await findKeys(pool, [key])).size === 1;
}

/** Those of these keys that have a booking. */
export async function findKeys(pool: Pool, keys: string[]): Promise<Set<string>> {
  const { rows } = await pool.query<{ key: string }>('SELECT idempotency_key AS key FROM bookings WHERE idempotency_key = ANY ($1::uuid[])', [keys]);
  return new Set(rows.map(({ key }) => key));
}

/** A booking as PostgreSQL describes it, where a missing value is null. */
type Row = { [Field in keyof Booking]-?: Booking[Field] | null } & { id: string };

function isFound(row: Partial<Row>): row is Row {
  return typeof row.id === 'string';
}

/** Leaves out what is missing. Fastify would write a null as 0 or as empty text. */
function withoutGaps(row: Row): Booking {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as unknown as Booking;
}

export async function findBooking(pool: Pool, id: string): Promise<Booking | undefined> {
  const { rows } = await pool.query<Row>(
    `WITH booking AS (SELECT * FROM bookings WHERE id = $1) ${DESCRIBE_BOOKING}`, [id]);
  return rows[0] && withoutGaps(rows[0]);
}

/**
 * Frees the berth at once, for the first in line whose journey fits (0020), and pays back what was paid.
 * If the booking has ended already, nothing changes, and the answer says how it ended.
 */
export async function cancelBooking(pool: Pool, id: string): Promise<Booking | undefined> {
  const { rows } = await pool.query<Row>(`
    WITH booking AS (
      UPDATE bookings SET status = 'cancelled'
      WHERE id = $1 AND status IN ('waiting', 'held', 'confirmed') RETURNING * -- The database skips a hold that is over (0016).
    ) ${DESCRIBE_BOOKING}`, [id]);
  return rows[0] ? withoutGaps(rows[0]) : findBooking(pool, id);
}

export interface Journey {
  runId: number;
  fromStop: number;
  toStop: number;
}

/** Turns train, date and stations into the numbers that the bookings table uses. */
export async function findJourney(pool: Pool, { train, date, from, to }: NewBooking): Promise<Journey | BookingRefusal> {
  const { rows } = await pool.query<{ runId: number; fromStop: number | null; toStop: number | null }>(`
    SELECT r.id AS "runId", f.position AS "fromStop", t.position AS "toStop"
    FROM runs r
    LEFT JOIN stops f ON f.train_number = r.train_number AND f.station = $3
    LEFT JOIN stops t ON t.train_number = r.train_number AND t.station = $4
    WHERE r.train_number = $1 AND r.departs_on = $2`, [train, date, from, to]);
  if (!rows[0]) return 'no_such_train';
  const { runId, fromStop, toStop } = rows[0];
  if (fromStop === null || toStop === null || fromStop >= toStop) return 'no_such_journey';
  return { runId, fromStop, toStop };
}
