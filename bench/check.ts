// Compares what the people of the rush were told with what the database holds.
import type { Client } from 'pg';
import type { Visit } from './people.ts';

export interface Told {
  key: string;
  ended: Visit['ended'];
  booking?: string;
  askedAt: number; // When their last request was due, on the clock of the machine.
}

export interface Comparison {
  violations: string[];
  /** Berths that are taken for people who never got an answer. That is nobody's mistake, but the berths stay blocked until these holds end. */
  berthsNobodyKnowsOf: number;
  /** An earlier copy of their request, whose connection was cut, booked after they had asked again and while that was being answered. */
  bookedMeanwhile: number;
}

export async function compareWithTold(owner: Client, people: Told[]): Promise<Comparison> {
  const { rows } = await owner.query<{ rule: string; count: number }>(`
    WITH told AS (SELECT * FROM unnest($1::uuid[], $2::text[], $3::uuid[], $4::timestamptz[]) AS t (key, ended, id, asked_at)),
      not_told AS (SELECT t.ended, k.booked_at < t.asked_at AS was_there, k.status FROM told t JOIN bookings k ON k.idempotency_key = t.key WHERE t.ended NOT IN ('held', 'waiting'))
    SELECT 'I3: somebody was told of a booking that is not there, or not theirs' AS rule, count(*)::integer
      FROM told t LEFT JOIN bookings k ON k.id = t.id AND k.idempotency_key = t.key WHERE t.ended IN ('held', 'waiting') AND k.id IS NULL
    UNION ALL SELECT 'I3: somebody heard "sold out" or a refusal, but a request of theirs had made a booking', count(*)::integer FROM not_told WHERE ended <> 'no final answer' AND was_there
    UNION ALL SELECT 'I3: a booking that nobody asked for', count(*)::integer FROM bookings k WHERE NOT EXISTS (SELECT FROM told WHERE key = k.idempotency_key)
    UNION ALL SELECT 'I6: a payment is neither used nor refunded, or both', count(*)::integer FROM payments p
      WHERE EXISTS (SELECT FROM bookings WHERE payment_id = p.id AND status = 'confirmed') = EXISTS (SELECT FROM outbox WHERE payment_id = p.id AND kind = 'refund')
    UNION ALL SELECT 'unknown', count(*)::integer FROM not_told WHERE ended = 'no final answer' AND status IN ('held', 'confirmed')
    UNION ALL SELECT 'meanwhile', count(*)::integer FROM not_told WHERE ended <> 'no final answer' AND NOT was_there`,
  [people.map(({ key }) => key), people.map(({ ended }) => ended), people.map(({ booking }) => booking ?? null), people.map(({ askedAt }) => new Date(askedAt).toISOString())]);
  const count = (name: string) => rows.find(({ rule }) => rule === name)?.count ?? NaN;
  return {
    violations: rows.filter((row) => /^I\d/.test(row.rule) && row.count > 0).map((row) => `${row.rule}: ${row.count}`),
    berthsNobodyKnowsOf: count('unknown'), bookedMeanwhile: count('meanwhile'),
  };
}
