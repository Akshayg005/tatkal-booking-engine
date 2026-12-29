import { Client } from 'pg';
import { withDatabase } from './helpers.ts';

export const DATE = '2030-06-15';

/** Adds a train of its own for one test, with sleeper berths S1-1, S1-2 and so on. Returns its number. */
export async function addTrain(
  { stations, berths }: { stations: string[]; berths: number }, database = 'booking_test',
): Promise<string> {
  return asOwner(async (owner) => {
    const { rows } = await owner.query<{ number: string }>("SELECT lpad(nextval('test_trains')::text, 5, '0') AS number");
    const number = rows[0]?.number ?? '';
    await owner.query('INSERT INTO trains VALUES ($1, $2)', [number, 'Test Express']);
    await owner.query(`INSERT INTO stops SELECT $1, position - 1, station
      FROM unnest($2::text[]) WITH ORDINALITY AS s (station, position)`, [number, stations]);
    await owner.query('INSERT INTO runs (train_number, departs_on) VALUES ($1, $2)', [number, DATE]);
    await owner.query("INSERT INTO fares SELECT $1, class, 15000 FROM unnest('{SL,3A,2A,1A}'::text[]) AS class", [number]);
    await owner.query(`INSERT INTO berths (train_number, class, coach, number)
      SELECT $1, 'SL', 'S1', n FROM generate_series(1, $2::integer) AS n`, [number, berths]);
    return number;
  }, database);
}

export async function asOwner<T>(work: (owner: Client) => Promise<T>, database = 'booking_test'): Promise<T> {
  const owner = new Client({ connectionString: withDatabase(database) });
  await owner.connect();
  try {
    return await work(owner);
  } finally {
    await owner.end();
  }
}
