// Claim: shutting down while a request is in progress lets that request finish.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildApp } from '../../src/app.ts';
import { createPool } from '../../src/db.ts';
import { NO_FIELDS } from '../../src/route-rules.ts';
import { DATABASE_URL, PAYMENT_SECRET, QUEUE_SECRET, allFrom } from '../helpers.ts';
import { openWire, portOf, settlesWithin, until } from './support.ts';

const answer = { type: 'object', additionalProperties: false, properties: { n: { type: 'integer' } } };

/** A listening app whose /slow route needs the database after the shutdown has begun. */
async function slowApp(t: TestContext) {
  const pool = createPool(DATABASE_URL);
  const app = buildApp({ queue: false, paymentSecret: PAYMENT_SECRET, pools: allFrom(pool), logger: false });
  let started = 0;
  app.get('/slow', { schema: { querystring: NO_FIELDS, response: { 200: answer } } }, async () => {
    started += 1;
    await sleep(300);
    const { rows } = await pool.query<{ n: number }>('SELECT 2 AS n');
    return rows[0];
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  // Without this, a connection that blocks the shutdown would also block the end of the test.
  t.after(async () => {
    app.server.closeAllConnections();
    await app.close();
  });
  return { app, port: portOf(app.server), started: () => started };
}

function get(port: number, path: string, agent: http.Agent | false): Promise<string> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, agent }, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      response.on('end', () => resolve(`${response.statusCode} ${body}`));
    }).on('error', reject);
  });
}

test('requests in progress can still use the database after the shutdown begins', async (t) => {
  const { app, port, started } = await slowApp(t);
  const requests = Array.from({ length: 40 }, () => get(port, '/slow', false));
  await until('all 40 requests to be in progress', () => started() === 40);
  const closed = app.close();
  assert.deepEqual(new Set(await Promise.all(requests)), new Set(['200 {"n":2}']));
  await closed;
});

test('the real server answers the request in progress, then exits cleanly', async (t) => {
  const wire = await openWire(t);
  const finder = net.createServer().listen(0, '127.0.0.1');
  await once(finder, 'listening');
  const port = portOf(finder);
  finder.close();
  await once(finder, 'close');

  // Windows cannot deliver SIGTERM to a process, so a message makes the server raise it on itself.
  const raiseSignals = 'process.on("message", (name) => process.emit(name)); process.channel.unref();';
  const child = fork(fileURLToPath(new URL('../../src/server.ts', import.meta.url)), {
    env: { ...process.env, DATABASE_URL: wire.url, HOST: '127.0.0.1', PORT: String(port), LOG_LEVEL: 'info', PAYMENT_SECRET, QUEUE_SECRET },
    execArgv: ['--import', `data:text/javascript,${encodeURIComponent(raiseSignals)}`],
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  t.after(() => child.kill('SIGKILL'));
  let log = '';
  child.stdout?.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  const exited = once(child, 'exit');
  await until('the server to listen', () => log.includes('listening'));
  assert.ok(wire.connections() >= 19, `only ${wire.connections()} connections to the database are open before the first request (SEC-045)`);

  assert.match(await get(port, '/health', false), /^200/);
  wire.freeze(true); // The next query waits until we let the answer through.
  const before = wire.queriesSeen();
  const request = get(port, '/health', false);
  await until('the query to reach the database', () => wire.queriesSeen() > before);
  child.send('SIGTERM');
  await until('the shutdown to begin', () => log.includes('SIGTERM received'));
  wire.freeze(false);

  assert.match(await request, /^200/);
  assert.deepEqual(await exited, [0, null]);
});

test('a finished request on a kept-open connection does not hold up the shutdown', async (t) => {
  const { app, port, started } = await slowApp(t);
  const agent = new http.Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  const request = get(port, '/slow', agent);
  await until('the request to be in progress', () => started() === 1);
  const closed = app.close();
  assert.equal(await request, '200 {"n":2}');
  assert.ok(await settlesWithin(closed, 3000), 'still not shut down 3 seconds after the last answer');
});

test('a client that never finishes its request does not hold up the shutdown until it is killed', async (t) => {
  const { app, port } = await slowApp(t);
  const accepted = once(app.server, 'connection');
  const client = net.connect(port, '127.0.0.1');
  client.on('error', () => undefined);
  t.after(() => client.destroy());
  client.write('GET /slow HTTP/1.1\r\nHost: localhost\r\n'); // The blank line that ends the request never comes.
  await accepted;
  await sleep(100);
  // Docker kills a container that is still running 10 seconds after the stop signal.
  assert.ok(await settlesWithin(app.close(), 9000), 'still not shut down after 9 seconds');
});
