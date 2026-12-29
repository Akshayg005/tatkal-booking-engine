import type { Pool } from 'pg';

export interface Payment {
  paymentId: string;
  bookingId: string;
  amountPaise: number;
}

/**
 * Stores a payment that has succeeded, and confirms its hold or writes down a refund, all in one statement. So every payment is
 * either used or refunded (I6), and a repeated message changes nothing (I3). "contradiction" means that the provider used this
 * number for a different payment before. Then nothing is saved, and somebody has to look at it.
 */
export async function recordPayment(
  pool: Pool, { paymentId, bookingId, amountPaise }: Payment,
): Promise<'confirmed' | 'refund' | 'repeated' | 'contradiction'> {
  const { rows } = await pool.query<{ stored: boolean; confirmed: boolean }>(`
    WITH paid AS (
      -- A copy that arrives at the same moment waits here until the first one is saved, and then does nothing.
      INSERT INTO payments (id, booking_id, amount_paise) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING *
    ), confirmed AS (
      -- The database skips a hold that is over, even if it ended while we waited for it (0016). Then the refund below is written.
      UPDATE bookings k SET status = 'confirmed', payment_id = paid.id FROM paid
      WHERE k.id = paid.booking_id AND k.status = 'held' AND k.fare_paise = paid.amount_paise
      RETURNING k.id
    ), message AS (
      INSERT INTO outbox (kind, booking_id) SELECT 'booking_confirmed', id FROM confirmed
    ), refund AS (
      INSERT INTO outbox (kind, booking_id, payment_id)
      SELECT 'refund', booking_id, id FROM paid WHERE NOT EXISTS (SELECT FROM confirmed)
    )
    SELECT EXISTS (SELECT FROM paid) AS stored, EXISTS (SELECT FROM confirmed) AS confirmed`, [paymentId, bookingId, amountPaise]);
  if (rows[0]?.stored) return rows[0].confirmed ? 'confirmed' : 'refund';
  // A question of its own, because the statement above cannot see a copy that was saved while it waited.
  const { rowCount } = await pool.query(
    'SELECT FROM payments WHERE id = $1 AND booking_id = $2 AND amount_paise = $3', [paymentId, bookingId, amountPaise]);
  return rowCount === 1 ? 'repeated' : 'contradiction';
}
