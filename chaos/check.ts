// What must be true after a chaos run. It only reads data: our tables, and what the programs outside have received. Nothing here uses the code that it checks.
import type { Client } from 'pg';

/** What the world outside knows. */
export interface Seen {
  /** The bookings that buyers were told about, one for each key that they used. */
  buyers: string[];
  /** Payments that succeeded at the provider. */
  payments: { paymentId: string; bookingId: string; amountPaise: number }[];
  /** Refunds and messages, without the repeats: each event once, by its id. */
  refunds: { eventId: string; paymentId: string; amountPaise: number }[];
  messages: { eventId: string; bookingId: string; kind: string }[];
}

const TAKEN = "status IN ('held', 'confirmed')";
const EVENTS_DUE = `
  SELECT id, 'booking_confirmed' AS kind FROM bookings WHERE payment_id IS NOT NULL
  UNION ALL SELECT id, 'booking_cancelled' FROM bookings WHERE payment_id IS NOT NULL AND status = 'cancelled'
  UNION ALL SELECT id, 'berth_offered' FROM bookings WHERE waitlist_number IS NOT NULL AND berth_id IS NOT NULL`;

/** Each query finds the cases that break the rule. "what" names one of them. */
const RULES: Record<string, string> = {
  'I1: a berth is sold twice': `
    SELECT a.id || ' and ' || b.id AS what FROM bookings a JOIN bookings b ON a.run_id = b.run_id AND a.berth_id = b.berth_id AND a.id < b.id
    WHERE a.${TAKEN} AND b.${TAKEN} AND a.from_stop < b.to_stop AND b.from_stop < a.to_stop`,
  'I2: a hold is still open after its deadline': `
    SELECT id AS what FROM bookings WHERE status = 'held' AND hold_expires_at < now()`,
  'I3: a buyer has no booking, or a booking has no buyer': `
    SELECT coalesce(k.id, b.id) AS what FROM bookings k FULL JOIN seen_buyers b ON b.id = k.id WHERE k.id IS NULL OR b.id IS NULL`,
  // One person for each journey is enough, because the answer is the same for all who wait for it. After a rush, 28,000 people wait for 45 journeys.
  'I4: somebody waits while a berth is free for their journey': `
    WITH w AS MATERIALIZED (SELECT DISTINCT ON (run_id, class, from_stop, to_stop) * FROM bookings WHERE status = 'waiting')
    SELECT w.id AS what FROM w JOIN berths b USING (train_number, class) WHERE NOT EXISTS (
      SELECT FROM bookings k WHERE k.run_id = w.run_id AND k.berth_id = b.id AND k.${TAKEN} AND k.from_stop < w.to_stop AND w.from_stop < k.to_stop)`,
  // The later person got a berth while an earlier one was waiting, whose journey lies within theirs, so it would have fitted. The times are those at which the
  // transactions began. PostgreSQL ends every statement after 2 seconds, so a smaller difference says nothing about the order.
  'I4: somebody was passed over': `
    WITH line AS (
      SELECT *, CASE WHEN berth_id IS NOT NULL THEN hold_expires_at - time_to_accept() END AS got_it_at FROM bookings WHERE waitlist_number IS NOT NULL
    )
    SELECT early.id || ' by ' || late.id AS what FROM line early JOIN line late USING (run_id, class)
    WHERE early.waitlist_number < late.waitlist_number AND early.from_stop >= late.from_stop AND early.to_stop <= late.to_stop
      AND late.got_it_at + interval '2 seconds' < coalesce(early.got_it_at, early.cancelled_at, 'infinity')`,
  'I6: a payment never reached us, or with another amount': `
    SELECT s.id AS what FROM seen_payments s LEFT JOIN payments p ON p.id = s.id AND p.amount_paise = s.amount_paise WHERE p.id IS NULL`,
  'I6: a payment is neither used nor refunded': `
    SELECT id AS what FROM payments p WHERE NOT EXISTS (SELECT FROM bookings WHERE payment_id = p.id AND status = 'confirmed')
      AND NOT EXISTS (SELECT FROM outbox WHERE payment_id = p.id AND kind = 'refund')`,
  'I6: a payment is both used and refunded': `
    SELECT p.id AS what FROM payments p JOIN bookings k ON k.payment_id = p.id AND k.status = 'confirmed'
    WHERE EXISTS (SELECT FROM outbox WHERE payment_id = p.id AND kind = 'refund') OR EXISTS (SELECT FROM seen_refunds WHERE payment_id = p.id)`,
  'I6: a payment was refunded twice': `
    SELECT payment_id AS what FROM seen_refunds GROUP BY 1 HAVING count(*) > 1`,
  'I6: a refund for nothing, or of a wrong amount': `
    SELECT r.payment_id AS what FROM seen_refunds r LEFT JOIN seen_payments p ON p.id = r.payment_id AND p.amount_paise = r.amount_paise WHERE p.id IS NULL`,
  'a job is not done': `
    SELECT kind || ' ' || id AS what FROM outbox WHERE done_at IS NULL`,
  'a job counts as done, but nobody has received it': `
    SELECT kind || ' ' || id AS what FROM outbox o WHERE done_at IS NOT NULL
      AND NOT EXISTS (SELECT FROM seen_refunds WHERE event_id = o.id) AND NOT EXISTS (SELECT FROM seen_messages WHERE event_id = o.id)`,
  'a message to a passenger was never written down': `
    SELECT kind || ' for ' || id AS what FROM (${EVENTS_DUE}) due WHERE NOT EXISTS (SELECT FROM outbox WHERE booking_id = due.id AND kind = due.kind)`,
  'a passenger got a message twice': `
    SELECT kind || ' for ' || booking_id AS what FROM seen_messages GROUP BY booking_id, kind HAVING count(*) > 1`,
  'a passenger got a message about something that did not happen': `
    SELECT kind || ' for ' || booking_id AS what FROM seen_messages s WHERE NOT EXISTS (SELECT FROM (${EVENTS_DUE}) due WHERE due.id = s.booking_id AND due.kind = s.kind)`,
};
export const RULE_NAMES = Object.keys(RULES);

/** Looks only for what may never be wrong, not even for a moment, because a berth is freed and given to the next person in one transaction. */
export const findProblemsNow = (owner: Client) => ask(owner, ['I1: a berth is sold twice', 'I4: somebody waits while a berth is free for their journey']);

/** Compares the tables with what the world outside has seen. Returns the cases for each broken rule, at most three of each. Needs the owner's rights. */
export async function findProblems(owner: Client, seen: Seen): Promise<Map<string, string[]>> {
  await owner.query(`
    DROP TABLE IF EXISTS pg_temp.seen_buyers, pg_temp.seen_payments, pg_temp.seen_refunds, pg_temp.seen_messages;
    CREATE TEMP TABLE seen_buyers (id uuid);
    CREATE TEMP TABLE seen_payments (id text, amount_paise integer);
    CREATE TEMP TABLE seen_refunds (event_id uuid, payment_id text, amount_paise integer);
    CREATE TEMP TABLE seen_messages (event_id uuid, booking_id uuid, kind text)`);
  await owner.query('INSERT INTO seen_buyers SELECT unnest($1::uuid[])', [seen.buyers]);
  await owner.query('INSERT INTO seen_payments SELECT * FROM unnest($1::text[], $2::integer[])',
    [seen.payments.map((each) => each.paymentId), seen.payments.map((each) => each.amountPaise)]);
  await owner.query('INSERT INTO seen_refunds SELECT * FROM unnest($1::uuid[], $2::text[], $3::integer[])',
    [seen.refunds.map((each) => each.eventId), seen.refunds.map((each) => each.paymentId), seen.refunds.map((each) => each.amountPaise)]);
  await owner.query('INSERT INTO seen_messages SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[])',
    [seen.messages.map((each) => each.eventId), seen.messages.map((each) => each.bookingId), seen.messages.map((each) => each.kind)]);

  return ask(owner, RULE_NAMES);
}

async function ask(owner: Client, rules: string[]): Promise<Map<string, string[]>> {
  const problems = new Map<string, string[]>();
  for (const rule of rules) {
    const { rows } = await owner.query<{ what: string }>(`${RULES[rule]} LIMIT 3`);
    if (rows.length > 0) problems.set(rule, rows.map(({ what }) => what));
  }
  return problems;
}
