import type { ClientBase, Pool } from 'pg';

const RETRY_FOR = 1000; // Milliseconds. No new try starts later than this.

export interface NewBooking {
  train: string;
  date: string;
  class: string;
  from: string;
  to: string;
  passengerName: string;
}

/** What the outside world may know about a booking. It leaves out the passenger's name. */
export interface Booking {
  id: string;
  status: 'confirmed' | 'cancelled';
  train: string;
  date: string;
  from: string;
  to: string;
  class: string;
  coach: string;
  berth: number;
}

export type BookingRefusal = 'no_such_train' | 'no_such_journey' | 'sold_out' | 'just_sold' | 'key_reused';

// Dates leave PostgreSQL as text, because pg would turn them into a moment in the server's own time zone.
// The query around it must define a part named "booking" first.
const DESCRIBE_BOOKING = `
  SELECT k.id, CASE WHEN k.cancelled_at IS NULL THEN 'confirmed' ELSE 'cancelled' END AS status,
    k.train_number AS train, to_char(r.departs_on, 'YYYY-MM-DD') AS date,
    f.station AS "from", t.station AS "to", b.class, b.coach, b.number AS berth
  FROM booking k
  JOIN runs r ON r.id = k.run_id
  JOIN berths b ON b.id = k.berth_id
  JOIN stops f ON f.train_number = k.train_number AND f.position = k.from_stop
  JOIN stops t ON t.train_number = k.train_number AND t.position = k.to_stop`;

/**
 * Books a berth that is free for the whole journey: the first one, or a random one after losing a race for it (0014).
 * A key that already has a booking gives that booking again, so sending a request twice never books twice (I3).
 * Only the benchmark passes tryOnce, to compare other ways to handle the race.
 */
export async function book(
  pool: Pool, wanted: NewBooking, key: string, tryOnce = tryToBook,
): Promise<Booking | BookingRefusal> {
  const journey = await findJourney(pool, wanted);
  if (typeof journey === 'string') return journey;
  const deadline = performance.now() + RETRY_FOR; // Only now, because findJourney may have waited for a free connection.
  let result = await tryOnce(pool, journey, wanted, key, 'first');
  while (result === 'just_sold' && performance.now() < deadline) {
    result = await tryOnce(pool, journey, wanted, key, 'random');
  }
  // The faster buyer may have been a copy of this very request. Then this last try finds its booking, and books nothing.
  if (result === 'just_sold' && await hasBooking(pool, key)) result = await tryOnce(pool, journey, wanted, key, 'random');
  return result;
}

/** One look and one try. "just_sold" means that a berth was free when we looked, but not when we booked. */
export async function tryToBook(
  database: Pool | ClientBase, journey: Journey, wanted: NewBooking, key: string, choice: 'first' | 'random',
): Promise<Booking | BookingRefusal> {
  const { rows } = await database.query<Booking & { id: string | null; reused: boolean; sawFreeBerth: boolean }>(`
    WITH earlier AS (
      SELECT * FROM bookings WHERE idempotency_key = $7
    ), free AS (
      SELECT b.id
      FROM berths b
      WHERE b.train_number = $2 AND b.class = $3 AND NOT EXISTS (
        SELECT FROM bookings k
        WHERE k.run_id = $1 AND k.berth_id = b.id AND k.segments && int4range($4, $5) AND k.cancelled_at IS NULL
      )
      ORDER BY CASE WHEN $8 THEN random() END, b.coach, b.number
      LIMIT 1
    ), new AS (
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key)
      SELECT $2, $1, free.id, $4, $5, $6, $7 FROM free
      WHERE NOT EXISTS (SELECT FROM earlier) -- A repeat must not wait for the sale of a berth that it does not need.
      -- Somebody may be taking the same berth, or using the same key, right now. Then PostgreSQL waits for them, and leaves
      -- ours out if theirs was saved: the database has the last word (I1, I3).
      ON CONFLICT DO NOTHING
      RETURNING *
    ), booking AS (
      SELECT * FROM earlier UNION ALL SELECT * FROM new
    )
    SELECT described.*, EXISTS (SELECT FROM free) AS "sawFreeBerth", EXISTS (
      SELECT FROM earlier e JOIN berths b ON b.id = e.berth_id
      WHERE (e.run_id, b.class, e.from_stop, e.to_stop, e.passenger_name) <> ($1, $3, $4, $5, $6)
    ) AS reused
    -- one_row makes sure that there is an answer even if there is no booking to describe.
    FROM (SELECT) one_row LEFT JOIN (${DESCRIBE_BOOKING}) described ON true`,
  [journey.runId, wanted.train, wanted.class, journey.fromStop, journey.toStop, wanted.passengerName, key, choice === 'random']);
  const [row] = rows;
  if (!row) throw new Error('the query always answers with one row');
  const { reused, sawFreeBerth, ...booking } = row;
  if (reused) return 'key_reused';
  if (booking.id !== null) return booking;
  return sawFreeBerth ? 'just_sold' : 'sold_out';
}

async function hasBooking(pool: Pool, key: string): Promise<boolean> {
  const { rowCount } = await pool.query('SELECT FROM bookings WHERE idempotency_key = $1', [key]);
  return rowCount === 1;
}

export async function findBooking(pool: Pool, id: string): Promise<Booking | undefined> {
  const { rows } = await pool.query<Booking>(
    `WITH booking AS (SELECT * FROM bookings WHERE id = $1) ${DESCRIBE_BOOKING}`, [id]);
  return rows[0];
}

/** Frees the berth at once. Cancelling again changes nothing and gives the same answer. */
export async function cancelBooking(pool: Pool, id: string): Promise<Booking | undefined> {
  const { rows } = await pool.query<Booking>(`
    WITH booking AS (
      UPDATE bookings SET cancelled_at = coalesce(cancelled_at, now()) WHERE id = $1 RETURNING *
    ) ${DESCRIBE_BOOKING}`, [id]);
  return rows[0];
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
