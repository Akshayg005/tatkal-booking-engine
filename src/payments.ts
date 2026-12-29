import type { Pool } from 'pg';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface Payment {
  paymentId: string;
  bookingId: string | null; // Null if the provider sent something that is not the id of any booking.
  amountPaise: number;
}

/**
 * Stores a payment that has succeeded, and confirms its hold or writes down a refund, all in one statement. So every payment is
 * either used or refunded (I6), and a repeated message changes nothing (I3). An id that nobody can read is no booking, so that payment
 * is refunded. If the provider used this number for a different payment before, nothing is saved, and the answer is that earlier payment.
 */
export async function recordPayment(
  pool: Pool, { paymentId, bookingId, amountPaise }: Payment,
): Promise<'confirmed' | 'refund' | 'repeated' | Payment> {
  const booking = isReadable(bookingId) ? bookingId : null;
  const { rows } = await pool.query<{ stored: boolean; confirmed: boolean }>(`
    WITH paid AS (
      -- A copy that arrives at the same moment waits here until the first one is saved, and then does nothing.
      INSERT INTO payments (id, booking_id, amount_paise) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING *
    ), confirmed AS (
      -- The database skips a hold that is over, even if it ended while we waited for it (0016). Then the refund below is written.
      -- The || '' keeps PostgreSQL from reading the index of all holds instead of finding this one by its id (migration 0013).
      UPDATE bookings k SET status = 'confirmed', payment_id = paid.id FROM paid
      WHERE k.id = paid.booking_id AND k.status || '' = 'held' AND k.fare_paise = paid.amount_paise
      RETURNING k.id
    ), message AS (
      INSERT INTO outbox (kind, booking_id) SELECT 'booking_confirmed', id FROM confirmed
    ), refund AS (
      INSERT INTO outbox (kind, booking_id, payment_id)
      SELECT 'refund', booking_id, id FROM paid WHERE NOT EXISTS (SELECT FROM confirmed)
    )
    SELECT EXISTS (SELECT FROM paid) AS stored, EXISTS (SELECT FROM confirmed) AS confirmed`, [paymentId, booking, amountPaise]);
  if (rows[0]?.stored) return rows[0].confirmed ? 'confirmed' : 'refund';
  // A question of its own, because the statement above cannot see a copy that was saved while it waited.
  const { rows: [earlier] } = await pool.query<Payment & { same: boolean }>(`
    SELECT booking_id AS "bookingId", amount_paise AS "amountPaise", booking_id IS NOT DISTINCT FROM $2 AND amount_paise = $3 AS same
    FROM payments WHERE id = $1`, [paymentId, booking, amountPaise]);
  if (!earlier) throw new Error('a payment that was already stored has disappeared');
  return earlier.same ? 'repeated' : { paymentId, bookingId: earlier.bookingId, amountPaise: earlier.amountPaise };
}

export function isReadable(bookingId: string | null): bookingId is string {
  return bookingId !== null && UUID.test(bookingId);
}
