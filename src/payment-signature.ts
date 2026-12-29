import { createHmac, timingSafeEqual } from 'node:crypto';

const MAX_AGE = 300; // Seconds. An old message that somebody recorded is worth nothing.

/** The header "payment-signature": the time and a proof that whoever sent these exact bytes at that time knows the secret. */
export function signMessage(secret: string, body: string | Buffer, seconds = Math.floor(Date.now() / 1000)): string {
  return `t=${seconds},v1=${proof(secret, body, String(seconds)).toString('hex')}`;
}

/** True if the provider signed these exact bytes in the last five minutes. Node joins a header that is sent twice, so it never matches. */
export function isSigned(secret: string, body: Buffer, signature: unknown): boolean {
  const [, seconds = '', given = ''] = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(typeof signature === 'string' ? signature : '') ?? [];
  if (given === '' || Math.abs(Date.now() / 1000 - Number(seconds)) > MAX_AGE) return false;
  return timingSafeEqual(Buffer.from(given, 'hex'), proof(secret, body, seconds)); // Takes equally long wherever they differ.
}

function proof(secret: string, body: string | Buffer, seconds: string): Buffer {
  return createHmac('sha256', secret).update(`${seconds}.`).update(body).digest();
}
