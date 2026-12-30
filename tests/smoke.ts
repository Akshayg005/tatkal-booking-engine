// node tests/smoke.ts: follows one booking through the running service, from the hold to the refund. Start it first with docker compose up.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const SERVER = 'http://127.0.0.1:3000';
const OUTSIDE = 'http://127.0.0.1:4000';
interface Booking { id: string; status: string; farePaise: number }

async function send<T>(url: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
    ...(body && { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }),
  });
  const text = await response.text();
  assert.ok(response.ok, `${url}: ${response.status} ${text}`);
  return JSON.parse(text) as T;
}

async function until<T>(what: string, look: () => Promise<T | undefined>): Promise<T> {
  for (const giveUp = Date.now() + 20_000; ; await sleep(200)) {
    const found = await look();
    if (found !== undefined) return found;
    assert.ok(Date.now() < giveUp, `gave up waiting for ${what}`);
  }
}
const seen = async (list: string, fits: (item: Record<string, unknown>) => boolean) =>
  (await send<{ items: Record<string, unknown>[] }>(`${OUTSIDE}/${list}`)).items.find(fits);

const wish = { train: '99001', date: '2030-01-01', class: 'SL', from: 'NDLS', to: 'PRYJ', passengerName: 'Smoke test' };
const key = randomUUID();
let ticket = ''; // Right after a start, or in a crowd, even the first buyer may have to wait for their turn.
const { id, farePaise } = await until('our turn', async () => {
  const answer = await send<Booking & { ticket: string }>(`${SERVER}/bookings`, wish, { 'idempotency-key': key, ...(ticket && { 'queue-ticket': ticket }) });
  if (answer.status !== 'queued') return answer;
  ({ ticket } = answer);
  return undefined;
});
const { paymentId } = await send<{ paymentId: string }>(`${OUTSIDE}/pay`, { bookingId: id, amountPaise: farePaise });
await until('the payment to confirm the booking', async () => (await send<Booking>(`${SERVER}/bookings/${id}`)).status === 'confirmed' || undefined);
await until('the message to the passenger', () => seen('passenger-messages', (each) => each.bookingId === id && each.kind === 'booking_confirmed'));
const cancel = await fetch(`${SERVER}/bookings/${id}/cancel`, { method: 'POST' });
assert.equal(cancel.status, 200, await cancel.text());
await until('the refund', () => seen('refunds', (each) => each.paymentId === paymentId && each.amountPaise === farePaise));
console.log('held, paid, confirmed, told the passenger, cancelled and refunded');
