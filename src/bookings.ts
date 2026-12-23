import type { Pool } from 'pg';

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

export type BookingRefusal = 'no_such_train' | 'no_such_journey' | 'sold_out' | 'just_sold';

// Dates leave PostgreSQL as text, because pg would turn them into a moment in the server's own time zone.
const DESCRIBE_BOOKING = `
  SELECT k.id, CASE WHEN k.cancelled_at IS NULL THEN 'confirmed' ELSE 'cancelled' END AS status,
    k.train_number AS train, to_char(r.departs_on, 'YYYY-MM-DD') AS date,
    f.station AS "from", t.station AS "to", b.class, b.coach, b.number AS berth
  FROM booking k
  JOIN runs r ON r.id = k.run_id
  JOIN berths b ON b.id = k.berth_id
  JOIN stops f ON f.train_number = k.train_number AND f.position = k.from_stop
  JOIN stops t ON t.train_number = k.train_number AND t.position = k.to_stop`;

/** Books the first berth that is free for the whole journey. */
export async function book(pool: Pool, wanted: NewBooking): Promise<Booking | BookingRefusal> {
  const journey = await findJourney(pool, wanted);
  if (typeof journey === 'string') return journey;
  const { rows } = await pool.query<Booking | { id: null }>(`
    WITH free AS (
      SELECT b.id
      FROM berths b
      WHERE b.train_number = $2 AND b.class = $3 AND NOT EXISTS (
        SELECT FROM bookings k
        WHERE k.run_id = $1 AND k.berth_id = b.id AND k.segments && int4range($4, $5) AND k.cancelled_at IS NULL
      )
      ORDER BY b.coach, b.number
      LIMIT 1
    ), booking AS (
      INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name)
      SELECT $2, $1, free.id, $4, $5, $6 FROM free
      -- Another buyer may be taking the same berth right now. PostgreSQL waits for that sale to finish, and leaves
      -- ours out if the other one was saved: the database has the last word (I1).
      ON CONFLICT ON CONSTRAINT no_berth_sold_twice DO NOTHING
      RETURNING *
    )
    SELECT described.* FROM free LEFT JOIN (${DESCRIBE_BOOKING}) described ON true`,
  [journey.runId, wanted.train, wanted.class, journey.fromStop, journey.toStop, wanted.passengerName]);
  const [found] = rows;
  if (!found) return 'sold_out';
  return found.id === null ? 'just_sold' : found; // A free berth without a booking: someone was faster.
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

interface Journey {
  runId: number;
  fromStop: number;
  toStop: number;
}

/** Turns train, date and stations into the numbers that the bookings table uses. */
async function findJourney(pool: Pool, { train, date, from, to }: NewBooking): Promise<Journey | BookingRefusal> {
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
