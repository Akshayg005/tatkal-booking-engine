// Attack on ending holds (0016): a class whose holds could not be ended once must not wait until all other trains are quiet.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createPool } from '../../src/db.ts';
import { Resting, expireHolds } from '../../src/jobs.ts';
import { migrate } from '../../src/migrate.ts';
import { PASSWORDS, appDatabase, withDatabase } from '../helpers.ts';
import { addTrain, asOwner } from '../trains.ts';

const DATABASE = 'booking_test_forgotten_attack'; // Its own, because it ends every hold that it finds.
const drop = () => asOwner((owner) => owner.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`), 'postgres');

before(async () => {
  await drop();
  await asOwner((owner) => owner.query(`CREATE DATABASE ${DATABASE}`), 'postgres');
  await migrate(withDatabase(DATABASE), PASSWORDS);
  await asOwner((owner) => owner.query('CREATE SEQUENCE test_trains'), DATABASE);
});
after(drop);

test('I2: a hold that somebody was changing for a moment is ended soon after, also while holds of other trains keep ending', async (t) => {
  const [buyer, worker] = [createPool(appDatabase(DATABASE)), createPool(appDatabase(DATABASE, 'booking_worker'))];
  t.after(() => Promise.all([buyer.end(), worker.end()]));
  const [one, other] = [await addTrain({ stations: ['A', 'B'], berths: 1 }, DATABASE), await addTrain({ stations: ['A', 'B'], berths: 1 }, DATABASE)];
  /** A hold that is over at once. */
  const hold = (train: string) => buyer.query(`
    INSERT INTO bookings (train_number, run_id, berth_id, from_stop, to_stop, passenger_name, idempotency_key, status, hold_expires_at)
    SELECT $1, r.id, b.id, 0, 1, 'Asha', gen_random_uuid(), 'held', now() FROM runs r JOIN berths b USING (train_number) WHERE train_number = $1`, [train]);
  const resting = new Resting();
  await hold(one);
  const client = await buyer.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT FROM bookings WHERE train_number = $1 FOR UPDATE', [one]); // As a payment does while it is being saved.
    assert.deepEqual(await expireHolds(worker, resting), { ended: 0, more: true });
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
  // Nobody is in the way any more. The class rests for a second, so four seconds are plenty.
  let rounds = 0;
  for (const end = performance.now() + 4_000; performance.now() < end; rounds += 1) {
    await hold(other);
    await expireHolds(worker, resting);
  }
  const { rows } = await buyer.query<{ status: string }>('SELECT status FROM bookings WHERE train_number = $1', [one]);
  assert.deepEqual(rows, [{ status: 'expired' }], `still held after ${rounds} rounds`);
});
