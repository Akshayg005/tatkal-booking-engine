// Runs before the tests: gives them fresh databases of their own, next to the one the server uses.
import { migrate } from '../src/migrate.ts';
import { PASSWORDS, withDatabase } from './helpers.ts';
import { asOwner } from './trains.ts';

// races.test.ts locks whole tables, which would hold up tests in other files if they shared a database. worker.test.ts would end
// their holds and take their jobs. queue.test.ts locks the only row of the waiting room.
for (const name of ['booking_test', 'booking_test_races', 'booking_test_worker', 'booking_test_queue', 'booking_test_outside', 'booking_test_chaos']) {
  await asOwner(async (owner) => {
    await owner.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await owner.query(`CREATE DATABASE ${name}`);
    // Do not wait for the disk. Deleting a database, as the migration tests do, can keep it busy for seconds, and
    // the server gives up on an answer after 2.5. A crash may then lose the latest changes, so never test crashes here.
    await owner.query(`ALTER DATABASE ${name} SET synchronous_commit = off`);
  }, 'postgres');
  await migrate(withDatabase(name), PASSWORDS);
  await asOwner((owner) => owner.query('CREATE SEQUENCE test_trains'), name); // Gives each test its own train number.
}
