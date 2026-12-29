// Simulated: the payment provider, and the service that passes our messages on to passengers. No real money moves. Everything is kept
// in memory, so this program forgets it all when it stops. A real one must keep the ids that it has seen.
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { isAllowedHost, readAllowedHosts } from '../src/allowed-hosts.ts';
import { isSigned, signMessage } from '../src/payment-signature.ts';

export interface OutsideOptions {
  serverUrl: string; // Where our server receives payment messages.
  paymentSecret: string; // Signs what the provider tells our server.
  outsideSecret: string; // Proves that refunds and messages come from our worker.
  allowedHosts?: string[]; // The names under which this program answers.
  mostOrders?: number;
  log?: (line: string) => void;
  longestPause?: number; // An event is received at once, but the answer to it takes up to this many milliseconds.
}

/** What a buyer can ask the provider for. Normally the payment works, and our server hears of it once and at once. */
interface Order {
  bookingId: string;
  amountPaise: number;
  fails?: boolean;
  copies?: number; // How often our server is told, all at the same moment.
  afterSeconds?: number; // Until our server is told.
}

type Event = { eventId: string } & Record<string, unknown>;

const LONGEST_REQUEST = 4_096; // Bytes.

export function buildOutside({
  serverUrl, paymentSecret, outsideSecret, allowedHosts = readAllowedHosts({}), mostOrders = 10_000, log = (line) => console.log(line), longestPause = 0,
}: OutsideOptions): http.Server {
  const payments: (Order & { paymentId: string; told: number })[] = [];
  const inbox = { '/refunds': new Map<string, Event>(), '/passenger-messages': new Map<string, Event>() };
  const repeats = { '/refunds': 0, '/passenger-messages': 0 };

  /** Tells our server about a payment, again and again until it says yes, as real providers do. After a clear no (4xx), a repeat would not help. */
  async function tell(payment: (typeof payments)[number]): Promise<void> {
    const { paymentId, bookingId, amountPaise, fails = false } = payment;
    const body = JSON.stringify({ type: fails ? 'payment.failed' : 'payment.succeeded', paymentId, bookingId, amountPaise });
    for (let pause = 100; server.listening; pause = Math.min(pause * 2, 5_000)) {
      try {
        const response = await fetch(new URL('/payments/messages', serverUrl), {
          method: 'POST', headers: { 'content-type': 'application/json', 'payment-signature': signMessage('payment', paymentSecret, body) }, body,
          signal: AbortSignal.timeout(5_000),
        });
        await response.body?.cancel();
        if (response.ok) {
          payment.told += 1;
          return;
        }
        log(`our server answered ${response.status} to payment ${paymentId}`);
        if (response.status < 500) return;
      } catch (error) {
        log(`our server did not answer to payment ${paymentId}: ${String(error)}`);
      }
      await sleep(pause, undefined, { ref: false });
    }
  }

  function pay({ bookingId, amountPaise, fails, copies, afterSeconds }: Order): { paymentId: string } {
    const payment = { bookingId, amountPaise, fails, copies, afterSeconds, paymentId: randomUUID(), told: 0 }; // Nothing else that was sent.
    payments.push(payment);
    void sleep((afterSeconds ?? 0) * 1_000, undefined, { ref: false })
      .then(() => Promise.all(Array.from({ length: copies ?? 1 }, () => tell(payment))));
    return { paymentId: payment.paymentId };
  }

  /** Whoever gets the same event twice does it once, but says yes both times. */
  function receive(path: keyof typeof inbox, event: Event): { eventId: string } {
    if (inbox[path].has(event.eventId)) repeats[path] += 1;
    else inbox[path].set(event.eventId, event);
    return { eventId: event.eventId };
  }

  /** Returns the status and the answer. */
  function answer({ method = '', url: path = '', headers }: http.IncomingMessage, body: Buffer): [number, object] {
    if (!isAllowedHost(allowedHosts, headers.host)) return [400, { error: 'bad_request', message: 'This program does not answer under this name.' }];
    if (path === '/refunds' || path === '/passenger-messages') {
      // The ids are in the order of the events, whatever order they arrived in. So the last message about a booking is the one that counts.
      if (method === 'GET') return [200, { items: [...inbox[path].values()].sort((a, b) => (a.eventId < b.eventId ? -1 : 1)), repeats: repeats[path] }];
      if (!isSigned('job', outsideSecret, body, headers.signature)) return [401, { error: 'wrong_signature' }];
      const event = readJson(body);
      return typeof event?.eventId === 'string' ? [200, receive(path, event as Event)] : [400, { error: 'bad_request' }];
    }
    if (method === 'GET' && path === '/payments') return [200, { items: payments }];
    if (method === 'GET' && path === '/health') return [200, { status: 'ok' }];
    if (method === 'POST' && path === '/pay') {
      // A browser asks first before it sends JSON from one site to another, and we say no to that question. Other types it would send at once.
      if (headers['content-type'] !== 'application/json') return [415, { error: 'bad_request', message: 'Send it with content-type: application/json.' }];
      const order = readJson(body);
      if (payments.length >= mostOrders) return [503, { error: 'full', message: 'Restart this program to pay again. It then forgets all payments.' }];
      return isOrder(order) ? [202, pay(order)] : [400, { error: 'bad_request', message: 'Send bookingId and amountPaise.' }];
    }
    return [404, { error: 'not_found' }];
  }

  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    let length = 0;
    request.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length > LONGEST_REQUEST) request.destroy();
      else chunks.push(chunk);
    });
    request.on('end', () => {
      const [status, said] = answer(request, Buffer.concat(chunks));
      const send = () => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(said));
      if (longestPause > 0 && 'eventId' in said) setTimeout(send, Math.random() * longestPause);
      else send();
    });
  });
  return server;
}

function readJson(body: Buffer): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(body.toString('utf8'));
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function isOrder(order: Record<string, unknown> | undefined): order is Record<string, unknown> & Order {
  if (!order) return false;
  const { bookingId, amountPaise, fails = false, copies = 1, afterSeconds = 0 } = order;
  const within = (value: unknown, lowest: number, highest: number) => typeof value === 'number' && value >= lowest && value <= highest;
  return typeof bookingId === 'string' && bookingId.length <= 100 && Number.isInteger(amountPaise) && within(amountPaise, 1, 2_147_483_647)
    && typeof fails === 'boolean' && Number.isInteger(copies) && within(copies, 1, 10) && within(afterSeconds, 0, 3_600);
}
