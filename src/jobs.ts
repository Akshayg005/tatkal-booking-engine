import type { Pool } from 'pg';
import { signMessage } from './payment-signature.ts';

const HOLDS_AT_ONCE = 100;
const LONGEST_REST = 60_000; // Milliseconds.
const LONGEST_ANSWER = 1_000; // Bytes.

export type JobKind = 'refund' | 'message';
export type Log = (level: 'info' | 'warn' | 'error', message: string, details?: object) => void;

/** The programs that pay refunds and pass on messages. */
export interface Outside {
  url: string; // Ends with a slash.
  secret: string; // Proves that a request comes from us. Never the one with which payment messages are signed.
}

export interface Job {
  id: string; // Whoever receives a job twice recognises it by this. Ids are in the order of the events, so the highest one is the latest.
  kind: 'booking_confirmed' | 'booking_cancelled' | 'berth_offered' | 'refund';
  attempts: number;
  bookingId: string | null;
  passengerName: string | null;
  payBefore: string | null; // Only for a berth from the waitlist.
  paymentId: string | null;
  amountPaise: number | null;
  paymentInUse: boolean;
}

/** Classes of one train on one day whose holds could not be ended, and when to try them again. */
export type Resting = Map<string, { tries: number; until: number }>;

/**
 * Ends holds that are over, for the class of one train on one day: the one that has waited for the longest time. A hold that somebody is changing
 * right now is left for later. If a class fails or nothing in it can be ended, it rests for a while, so that it never holds up the others. The caller keeps
 * "resting" from one round to the next. Returns how many holds it ended, and whether there may be more.
 */
export async function expireHolds(pool: Pool, resting: Resting = new Map(), log?: Log): Promise<{ ended: number; more: boolean }> {
  const asleep = [...resting].filter(([, { until }]) => until > performance.now()).map(([line]) => line);
  const { rows: [next] } = await pool.query<{ run: number; class: string; line: string }>(`
    SELECT run_id AS run, class, run_id || ' ' || class AS line FROM bookings
    WHERE status = 'held' AND hold_expires_at <= now() AND run_id || ' ' || class <> ALL ($1)
    ORDER BY run_id || ' ' || class = ANY ($2), hold_expires_at LIMIT 1`, [asleep, [...resting.keys()]]); // First those that have not failed.
  if (!next) { // So the classes whose rest is over have nothing left to end. The other worker ended their holds, or the buyers paid.
    for (const line of resting.keys()) if (!asleep.includes(line)) resting.delete(line);
    return { ended: 0, more: false };
  }
  let ended = 0;
  try {
    const { rowCount } = await pool.query(`
      WITH over AS MATERIALIZED (
        SELECT id FROM bookings WHERE status = 'held' AND hold_expires_at <= now() AND run_id = $1 AND class = $2
        ORDER BY hold_expires_at LIMIT ${HOLDS_AT_ONCE} FOR UPDATE SKIP LOCKED
      )
      UPDATE bookings k SET status = 'expired' FROM over WHERE k.id = over.id`, [next.run, next.class]);
    ended = rowCount ?? 0;
  } catch (error) {
    log?.('error', 'ending holds failed for one class of a train, the others go on', { run: next.run, class: next.class, err: error });
  }
  if (ended > 0) {
    resting.delete(next.line);
  } else {
    // A second, then twice as long after every further try. Each failure can cost two seconds, so classes that keep failing must not come back too often.
    const tries = (resting.get(next.line)?.tries ?? 0) + 1;
    resting.set(next.line, { tries, until: performance.now() + Math.min(1_000 * 2 ** (tries - 1), LONGEST_REST) });
  }
  return { ended, more: true };
}

/**
 * Takes one job that is due. Nobody else gets it for 10 seconds, and after every further try for twice as long, up to 5 minutes.
 * So if this worker dies, the job comes back by itself.
 */
export async function takeJob(pool: Pool, kind: JobKind): Promise<Job | undefined> {
  const { rows } = await pool.query<Job>(`
    WITH due AS MATERIALIZED (
      SELECT id FROM outbox WHERE done_at IS NULL AND (kind = 'refund') = $1 AND next_try_at <= now()
      ORDER BY next_try_at LIMIT 1 FOR UPDATE SKIP LOCKED
    ), taken AS (
      UPDATE outbox o SET attempts = least(attempts + 1, 1000000), next_try_at = now() + make_interval(secs => least(10 * 2 ^ least(attempts, 5), 300))
      FROM due WHERE o.id = due.id RETURNING o.*
    )
    SELECT t.id, t.kind, t.attempts, t.booking_id AS "bookingId", k.passenger_name AS "passengerName",
      CASE WHEN t.kind = 'berth_offered' THEN to_char(k.hold_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS "payBefore",
      t.payment_id AS "paymentId", p.amount_paise AS "amountPaise",
      EXISTS (SELECT FROM bookings b WHERE b.id = p.booking_id AND b.payment_id = p.id AND b.status = 'confirmed') AS "paymentInUse"
    FROM taken t LEFT JOIN bookings k ON k.id = t.booking_id LEFT JOIN payments p ON p.id = t.payment_id`, [kind === 'refund']);
  return rows[0];
}

/** Tells the other program about a job. It has to repeat the job's id within the time limit, and anything else is an error. */
export async function sendJob(outside: Outside, job: Job, timeLimit = 5_000): Promise<void> {
  const { id, kind, bookingId, passengerName, payBefore, paymentId, amountPaise, paymentInUse } = job;
  // The database refuses such a refund. This is a second look, because money that has left does not come back.
  if (kind === 'refund' && paymentInUse) throw new Error('a booking is using this payment, so it is not refunded');
  const [path, fields] = kind === 'refund'
    ? ['refunds', { eventId: id, paymentId, amountPaise }]
    : ['passenger-messages', { eventId: id, kind, bookingId, passengerName, ...(payBefore !== null && { payBefore }) }];
  const body = JSON.stringify(fields);
  const response = await fetch(new URL(path, outside.url), {
    method: 'POST', headers: { 'content-type': 'application/json', signature: signMessage('job', outside.secret, body) }, body,
    redirect: 'error', signal: AbortSignal.timeout(timeLimit), // Also ends an answer that never stops.
  });
  const answer = await readShort(response); // Always, because otherwise the connection stays busy.
  if (!response.ok) throw new Error(`the other program answered ${response.status}`);
  if (!names(answer, id)) throw new Error('the other program did not say which job it has done');
}

async function readShort(response: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const part of response.body ?? []) {
    length += part.length;
    if (length > LONGEST_ANSWER) throw new Error('the answer of the other program is too long'); // Leaving the loop drops the rest.
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

function names(answer: string, eventId: string): boolean {
  try {
    return (JSON.parse(answer) as { eventId?: unknown } | null)?.eventId === eventId;
  } catch {
    return false; // The parser's own message would repeat the answer in our log.
  }
}

export async function finishJob(pool: Pool, id: string): Promise<void> {
  await pool.query('UPDATE outbox SET done_at = now() WHERE id = $1 AND done_at IS NULL', [id]);
}

/**
 * Takes one job, sends it, and notes that it worked. Returns true if there was one, because then there may be more.
 * If we die after sending and before noting, the job is sent again (0018).
 */
export async function doJob(pool: Pool, outside: Outside, kind: JobKind, log: Log, timeLimit?: number): Promise<boolean> {
  const job = await takeJob(pool, kind);
  if (!job) return false;
  try {
    await sendJob(outside, job, timeLimit);
    await finishJob(pool, job.id);
  } catch (error) {
    // A job is never given up. After ten tries, somebody should look at it.
    log(job.attempts < 10 ? 'warn' : 'error', 'a job failed and will be tried again', { job: job.id, kind: job.kind, attempts: job.attempts, err: error });
  }
  return true;
}
