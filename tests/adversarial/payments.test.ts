// Claim (0016): a buyer who has seen "expired" never gets the booking after all.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, type Pool } from 'pg';
import { buildApp } from '../../src/app.ts';
import type { Booking } from '../../src/bookings.ts';
import { createPools } from '../../src/db.ts';
import { recordPayment } from '../../src/payments.ts';
import { DATABASE_URL, PAYMENT_SECRET, withNewKey } from '../helpers.ts';
import { DATE, addTrain } from '../trains.ts';

async function setUp(t: TestContext, holdSeconds: number) {
  const app = buildApp({ queue: false, pools: createPools(DATABASE_URL), logger: false, holdSeconds, paymentSecret: PAYMENT_SECRET });
  t.after(() => app.close());
  const train = await addTrain({ stations: ['A', 'B'], berths: 1 });
  const response = await app.inject({
    method: 'POST', url: '/bookings', headers: withNewKey(),
    payload: { train, date: DATE, class: 'SL', from: 'A', to: 'B', passengerName: 'Asha' },
  });
  assert.equal(response.statusCode, 201, response.body);
  const { id, farePaise = 0, holdExpiresAt = '' } = response.json<Booking>();
  const status = async () => (await app.inject({ method: 'GET', url: `/bookings/${id}` })).json<Booking>().status;
  return { status, holdExpiresAt, payment: { paymentId: `pay_${randomUUID()}`, bookingId: id, amountPaise: farePaise } };
}

test('I2: a booking that a buyer has seen as expired stays expired, even if saving its payment takes past the deadline', async (t) => {
  const { status, holdExpiresAt, payment } = await setUp(t, 1);
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  t.after(() => client.end());
  // A payment that got its turn in time, but whose save is slow: everything is done except the end of the COMMIT.
  await client.query('BEGIN');
  assert.equal(await recordPayment(client as unknown as Pool, payment), 'confirmed');
  await sleep(Date.parse(holdExpiresAt) - Date.now() + 100);
  const during = await status();
  await client.query('COMMIT');
  const after = await status();
  assert.ok(during !== 'expired' || after === 'expired', `the buyer saw "${during}", and then "${after}"`);
});
