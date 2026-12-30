import { once } from 'node:events';
import net from 'node:net';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { DATABASE_URL } from '../helpers.ts';

/** A private wire to the shared database, so a test can cut or freeze only its own connections. */
export interface Wire {
  url: string;
  cut(): void; // Every open connection drops.
  refuse(on: boolean): void; // New connections are dropped at once.
  freeze(on: boolean): void; // Connections stay open, but answers wait until the freeze ends.
  connections(): number; // How many are open right now.
  queriesSeen(): number; // How many times "SELECT 1" was sent to the database.
}

export async function openWire(t: TestContext): Promise<Wire> {
  const target = new URL(DATABASE_URL);
  const sockets = new Set<net.Socket>();
  let refusing = false;
  let frozen = false;
  let held: (() => void)[] = [];
  let queries = 0;

  const server = net.createServer((near) => {
    if (refusing) {
      near.destroy();
      return;
    }
    const far = net.connect(Number(target.port || 5432), target.hostname);
    for (const socket of [near, far]) {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        sockets.delete(socket);
        near.destroy();
        far.destroy();
      });
    }
    near.on('data', (chunk) => {
      if (chunk.includes('SELECT 1')) queries += 1;
      far.write(chunk);
    });
    far.on('data', (chunk) => {
      if (frozen) held.push(() => near.write(chunk));
      else near.write(chunk);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  t.after(() => {
    cut();
    server.close();
  });

  const url = new URL(DATABASE_URL);
  url.hostname = '127.0.0.1';
  url.port = String(portOf(server));
  return {
    url: url.href,
    cut,
    refuse: (on) => { refusing = on; },
    freeze: (on) => {
      frozen = on;
      if (on) return;
      for (const send of held) send();
      held = [];
    },
    connections: () => sockets.size / 2, // One on each side.
    queriesSeen: () => queries,
  };
}

export function portOf(server: net.Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the server is not listening on a port');
  return address.port;
}

/** Waits for a condition, and fails loudly instead of hanging. A laptop on battery can take 5 seconds to start the server. */
export async function until(what: string, condition: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`gave up waiting: ${what}`);
    await sleep(5);
  }
}

/** True if the promise settles in time. */
export async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return Promise.race([promise.then(() => true, () => true), sleep(ms, false, { ref: false })]);
}
