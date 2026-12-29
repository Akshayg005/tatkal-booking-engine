import type { Pool } from 'pg';

const HOLDS_AT_ONCE = 100;
const JOBS_AT_ONCE = 10;

export interface Job {
  id: string; // Whoever receives a job twice recognises it by this.
  kind: 'booking_confirmed' | 'refund';
  attempts: number;
  bookingId: string;
  passengerName: string | null;
  paymentId: string | null;
  amountPaise: number | null;
  paymentInUse: boolean;
}

/**
 * Ends holds that are over, the oldest first. A hold that somebody is changing right now is left for the next round.
 * Returns how many it ended, and whether there may be more.
 */
export async function expireHolds(pool: Pool): Promise<{ ended: number; more: boolean }> {
  const { rowCount } = await pool.query(`
    WITH over AS MATERIALIZED (
      SELECT id FROM bookings WHERE status = 'held' AND hold_expires_at <= now()
      ORDER BY hold_expires_at LIMIT ${HOLDS_AT_ONCE} FOR UPDATE SKIP LOCKED
    )
    UPDATE bookings k SET status = 'expired' FROM over WHERE k.id = over.id`);
  const ended = rowCount ?? 0;
  return { ended, more: ended === HOLDS_AT_ONCE };
}

/**
 * Takes the jobs that are due. Nobody else gets them for 10 seconds, and after every further try for twice as long, up to 5 minutes.
 * So if this worker dies, the job comes back by itself.
 */
export async function takeJobs(pool: Pool): Promise<Job[]> {
  const { rows } = await pool.query<Job>(`
    WITH due AS MATERIALIZED (
      SELECT id FROM outbox WHERE done_at IS NULL AND next_try_at <= now()
      ORDER BY next_try_at LIMIT ${JOBS_AT_ONCE} FOR UPDATE SKIP LOCKED
    ), taken AS (
      UPDATE outbox o SET attempts = attempts + 1, next_try_at = now() + make_interval(secs => least(10 * 2 ^ least(attempts, 5), 300))
      FROM due WHERE o.id = due.id RETURNING o.*
    )
    SELECT t.id, t.kind, t.attempts, t.booking_id AS "bookingId", k.passenger_name AS "passengerName",
      t.payment_id AS "paymentId", p.amount_paise AS "amountPaise",
      EXISTS (SELECT FROM bookings b WHERE b.id = p.booking_id AND b.payment_id = p.id AND b.status = 'confirmed') AS "paymentInUse"
    FROM taken t LEFT JOIN bookings k ON k.id = t.booking_id LEFT JOIN payments p ON p.id = t.payment_id`);
  return rows;
}

/** Tells the other program about a job. Anything but a clear yes within the time limit is an error. */
export async function sendJob(outsideUrl: string, job: Job, timeLimit = 5_000): Promise<void> {
  const { id, kind, bookingId, passengerName, paymentId, amountPaise, paymentInUse } = job;
  // The database refuses such a refund. This is for a payment that was used after its refund had been written.
  if (kind === 'refund' && paymentInUse) throw new Error('a booking is using this payment, so it is not refunded');
  const [path, body] = kind === 'refund'
    ? ['refunds', { eventId: id, paymentId, amountPaise }]
    : ['passenger-messages', { eventId: id, kind, bookingId, passengerName }];
  const response = await fetch(new URL(path, outsideUrl), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(timeLimit),
  });
  await response.body?.cancel(); // Otherwise the connection stays busy.
  if (!response.ok) throw new Error(`the other program answered ${response.status}`);
}

export async function finishJob(pool: Pool, id: string): Promise<void> {
  await pool.query('UPDATE outbox SET done_at = now() WHERE id = $1', [id]);
}

export type Log = (level: 'info' | 'warn' | 'error', message: string, details?: object) => void;

/**
 * Takes the jobs that are due, sends them all at once, and notes each one that worked. Returns true if there may be more.
 * If we die after sending and before noting, the job is sent again (0018).
 */
export async function doJobs(pool: Pool, outsideUrl: string, log: Log, timeLimit?: number): Promise<boolean> {
  const jobs = await takeJobs(pool);
  await Promise.all(jobs.map(async (job) => {
    const { id, kind, attempts } = job;
    try {
      await sendJob(outsideUrl, job, timeLimit);
      await finishJob(pool, id);
    } catch (error) {
      // A job is never given up. After ten tries, somebody should look at it.
      log(attempts < 10 ? 'warn' : 'error', 'a job failed and will be tried again', { job: id, kind, attempts, err: error });
    }
  }));
  return jobs.length === JOBS_AT_ONCE;
}
