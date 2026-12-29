import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { describe, it, type TestContext } from 'node:test';
import { createPool } from '../src/db.ts';
import { NO_FIELDS } from '../src/route-rules.ts';
import { portOf } from './adversarial/support.ts';
import { DATABASE_URL, appForTest } from './helpers.ts';

/** Sends an unfinished request, and returns how long the server put up with it. */
async function msUntilDropped(t: TestContext, unfinishedRequest: string): Promise<number> {
  const app = appForTest(t);
  const schema = { querystring: NO_FIELDS, body: NO_FIELDS, response: { 200: NO_FIELDS } };
  app.post('/try', { schema }, () => ({}));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const client = net.connect(portOf(app.server), '127.0.0.1');
  t.after(() => client.destroy());
  client.on('error', () => undefined);
  const dropped = new Promise((resolve) => client.on('close', resolve));
  client.resume();
  await once(client, 'connect');
  client.write(unfinishedRequest);
  const start = Date.now();
  const drip = setInterval(() => client.write('1'), 1000); // Stays active, so only a total limit helps.
  t.after(() => clearInterval(drip));
  await dropped;
  return Date.now() - start;
}

// These wait for real time limits, so they run side by side.
describe('time limits', { concurrency: true }, () => {
  it('drops a client that never finishes its headers after about 5 seconds', async (t) => {
    const ms = await msUntilDropped(t, 'GET /health HTTP/1.1\r\nHost: localhost\r\nX-Slow: ');
    assert.ok(ms > 4000 && ms < 8000, `took ${ms} ms`);
  });

  it('drops a client that never finishes its body after about 10 seconds', async (t) => {
    const ms = await msUntilDropped(
      t, 'POST /try HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n',
    );
    assert.ok(ms < 13_000, `took ${ms} ms`);
  });

  it('ends a transaction that is left open for 5 seconds, and its connection never goes back to the pool', async (t) => {
    const pool = createPool(DATABASE_URL);
    t.after(() => pool.end());
    const client = await pool.connect();
    const lost = once(client, 'error');
    await client.query('BEGIN');
    const start = Date.now();
    const [error] = await lost as [{ code?: string }];
    assert.equal(error.code, '25P03');
    assert.ok(Date.now() - start > 4000 && Date.now() - start < 8000, `took ${Date.now() - start} ms`);
    await assert.rejects(client.query('COMMIT'));
    client.release(true);
    assert.equal((await pool.query('SELECT 1 AS one')).rowCount, 1);
  });

  it('stops a query that runs for more than 2 seconds', async (t) => {
    const pool = createPool(DATABASE_URL);
    t.after(() => pool.end());
    const start = Date.now();
    await assert.rejects(pool.query('SELECT pg_sleep(6)'), /statement timeout/);
    assert.ok(Date.now() - start < 4000, `took ${Date.now() - start} ms`);
  });
});
