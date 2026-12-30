import { DatabaseError, type Pool } from 'pg';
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

/** What a worker remembers between two rounds: the classes of one train on one day whose holds could not be ended, and when to try them again. */
export class Resting extends Map<string, { failures: number; until: number; atOnce: number }> {
  oneByOneUntil = 0; // Until then only one class at a time, because a round with many of them has failed.
  othersFirst = true; // The next round is for all the others, so that failing classes never get two in a row.
  nextTry = 0; // Until then, classes that have failed only get a round when the others have nothing to end.

  /** Classes that have failed, and those that are not yet back to full steps. Not those whose holds were only being changed by somebody else, because such holds are skipped. */
  setApart(): string[] {
    return [...this].filter(([, { failures, atOnce }]) => failures > 0 || atOnce < HOLDS_AT_ONCE).map(([line]) => line);
  }
}

/**
 * Ends up to a hundred holds that are over, the oldest first. Returns how many, and whether there may be more. A hold that somebody is changing right
 * now is left for later. Normally one round takes the holds of any trains together, because after a rush many trains have some that end at the same moment.
 * If such a round fails, the rounds take one class of one train at a time, until the one that fails is found. It rests for a while, and the others go on.
 * After its rest it gets rounds of its own between those of the others, until all its holds are ended.
 */
export async function expireHolds(pool: Pool, resting = new Resting(), log?: Log): Promise<{ ended: number; more: boolean }> {
  const start = performance.now();
  if (start >= resting.oneByOneUntil) {
    const apart = resting.setApart();
    const rested = apart.filter((line) => (resting.get(line)?.until ?? 0) <= start);
    // Without this, a class that has failed once would wait until no other train has a hold to end, and in a rush that can take very long.
    if (rested.length > 0 && !resting.othersFirst && start >= resting.nextTry) {
      resting.othersFirst = true;
      try {
        return await endHoldsOfOneClass(pool, resting, log, rested);
      } finally {
        const end = performance.now();
        resting.nextTry = end + 2 * (end - start); // At most a third of the time, because a class that fails again can cost two seconds.
      }
    }
    try {
      const ended = await endHolds(pool, "run_id || ' ' || class <> ALL ($1)", [apart]);
      if (ended > 0) {
        resting.othersFirst = false;
        return { ended, more: true };
      }
    } catch (error) {
      if (!(error instanceof DatabaseError)) throw error; // Not the fault of a class: the database cannot be reached.
      log?.('error', 'ending holds failed, so now one class of one train at a time', { err: error });
      resting.oneByOneUntil = performance.now() + 10_000; // If no class fails by itself, they were only too much together.
      return { ended: 0, more: true };
    }
  }
  return endHoldsOfOneClass(pool, resting, log);
}

/** Ends holds of one class of one train: any class, or one of those that are given. */
async function endHoldsOfOneClass(pool: Pool, resting: Resting, log?: Log, among?: string[]): Promise<{ ended: number; more: boolean }> {
  const now = performance.now();
  const asleep = [...resting].filter(([, { until }]) => until > now).map(([line]) => line);
  // First the classes that have not failed. Then the one that should have had its turn the longest ago: after one failure a class rests for a short time only,
  // so it does not wait for those that fail again and again.
  const failed = [...resting].sort(([, a], [, b]) => a.until - b.until).map(([line]) => line);
  const { rows: [next] } = await pool.query<{ run: number; class: string; line: string }>(`
    SELECT run_id AS run, class, run_id || ' ' || class AS line FROM bookings
    WHERE status = 'held' AND hold_expires_at <= now() AND run_id || ' ' || class <> ALL ($1) AND ($3::text[] IS NULL OR run_id || ' ' || class = ANY ($3))
    ORDER BY array_position($2::text[], run_id || ' ' || class) NULLS FIRST, hold_expires_at LIMIT 1`, [asleep, failed, among]);
  if (!next) { // So the classes whose rest is over have nothing left to end. The other worker ended their holds, or the buyers paid.
    for (const line of among ?? resting.keys()) if (!asleep.includes(line)) resting.delete(line);
    return { ended: 0, more: among !== undefined };
  }
  const known = resting.setApart().includes(next.line);
  let { failures, atOnce } = resting.get(next.line) ?? { failures: 0, atOnce: HOLDS_AT_ONCE };
  let rest = 1_000; // Also if somebody else is changing all its holds right now, such as the other worker. That is no failure, so the rest stays short.
  try {
    const start = performance.now();
    const ended = await endHolds(pool, 'run_id = $1 AND class = $2', [next.run, next.class], atOnce);
    if (ended > 0) {
      const finished = ended < atOnce;
      if (performance.now() - start < 500) atOnce = Math.min(atOnce * 4, HOLDS_AT_ONCE); // Four times as many still fit into the two seconds.
      if (finished || atOnce === HOLDS_AT_ONCE) resting.delete(next.line); // As good as new.
      else resting.set(next.line, { failures: 0, until: performance.now(), atOnce });
      return { ended, more: true };
    }
  } catch (error) {
    log?.('error', 'ending holds failed for one class of a train, the others go on', { run: next.run, class: next.class, err: error });
    // A second, then twice as long after every further failure. Each can cost two seconds, so classes that keep failing must not come back too often.
    rest = Math.min(1_000 * 2 ** failures, LONGEST_REST);
    failures += 1;
    atOnce = Math.max(1, Math.floor(atOnce / 4)); // Perhaps nobody is in the way, and it is only too much: one berth can serve many short journeys.
    // This was the one, unless there are more of them. If we knew it already, it says nothing about the others, and they go on together.
    if (!known) resting.oneByOneUntil = performance.now() + 1_000;
  }
  resting.set(next.line, { failures, until: performance.now() + rest, atOnce });
  return { ended: 0, more: true };
}

async function endHolds(pool: Pool, which: string, values: unknown[], atOnce = HOLDS_AT_ONCE): Promise<number> {
  const { rowCount } = await pool.query(`
    WITH over AS MATERIALIZED (
      SELECT id FROM bookings WHERE status = 'held' AND hold_expires_at <= now() AND ${which}
      ORDER BY hold_expires_at LIMIT ${atOnce} FOR UPDATE SKIP LOCKED
    )
    UPDATE bookings k SET status = 'expired' FROM over WHERE k.id = over.id`, values);
  return rowCount ?? 0;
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
      EXISTS (SELECT FROM bookings b WHERE b.id = p.booking_id AND b.payment_id = p.id AND b.status || '' = 'confirmed') AS "paymentInUse"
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
  // With "done_at IS NULL", PostgreSQL could read the index of all open jobs instead of finding this one by its id (migration 0013).
  await pool.query("UPDATE outbox SET done_at = now() WHERE id = $1 AND coalesce(done_at, 'infinity') = 'infinity'", [id]);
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
