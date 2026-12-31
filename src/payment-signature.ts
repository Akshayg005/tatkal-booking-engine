import { createHmac, timingSafeEqual } from 'node:crypto';

/** What is signed: a payment message to our server, a job that our worker sends out, a place in the waiting room, or a turn there that was renewed. Part of the proof, so that one never passes for the other. */
type Purpose = 'payment' | 'job' | 'queue' | 'turn';

const MAX_AGE = 300; // Seconds. An old message that somebody recorded is worth nothing. Tickets have a limit of their own.

/** The value of the signature header: the time and a proof that whoever sent these exact bytes at that time knows the secret. */
export function signMessage(purpose: Purpose, secret: string, body: string | Buffer, seconds = Math.floor(Date.now() / 1000)): string {
  return `t=${seconds},v1=${proof(purpose, secret, body, String(seconds)).toString('hex')}`;
}

/**
 * True if somebody who knows the secret signed these exact bytes for this purpose in the last five minutes, or in the last maxAge seconds.
 * Node joins a header that is sent twice, so it never matches.
 */
export function isSigned(purpose: Purpose, secret: string, body: Buffer, signature: unknown, { maxAge = MAX_AGE, now = Date.now() } = {}): boolean {
  const [, seconds = '', given = ''] = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(typeof signature === 'string' ? signature : '') ?? [];
  if (given === '' || Math.abs(now / 1000 - Number(seconds)) > maxAge) return false;
  return timingSafeEqual(Buffer.from(given, 'hex'), proof(purpose, secret, body, seconds)); // Takes equally long wherever they differ.
}

function proof(purpose: Purpose, secret: string, body: string | Buffer, seconds: string): Buffer {
  return createHmac('sha256', secret).update(`${purpose}.${seconds}.`).update(body).digest();
}
