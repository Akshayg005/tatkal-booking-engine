// Run by database.test.ts in its own process, because the attack may crash that process.
// The /transaction route uses the pool the way the pg docs show: connect, BEGIN, work, release.
import { setTimeout as sleep } from 'node:timers/promises';
import { buildApp } from '../../src/app.ts';
import { createPool } from '../../src/db.ts';
import { NO_FIELDS } from '../../src/route-rules.ts';
import { portOf } from './support.ts';
import { PAYMENT_SECRET, allFrom } from '../helpers.ts';

const pool = createPool(process.env.DATABASE_URL ?? '');
const app = buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools: allFrom(pool), logger: false });

app.get('/transaction', { schema: { querystring: NO_FIELDS, response: { 200: NO_FIELDS } } }, async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    process.send?.('in transaction');
    await sleep(300);
    await client.query('COMMIT');
    return {};
  } finally {
    client.release();
  }
});

await app.listen({ host: '127.0.0.1', port: 0 });
process.send?.(portOf(app.server));
