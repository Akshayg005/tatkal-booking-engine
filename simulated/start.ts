// Starts the simulated payment provider and message service. For local use only: whoever can reach it can "pay" for a booking.
import { once } from 'node:events';
import { readAllowedHosts } from '../src/allowed-hosts.ts';
import { buildOutside } from './outside.ts';

const { SERVER_URL: serverUrl = '', PAYMENT_SECRET: paymentSecret = '', OUTSIDE_SECRET: outsideSecret = '', HOST = '127.0.0.1', PORT = '4000' } = process.env;
if (!URL.canParse(serverUrl)) throw new Error('SERVER_URL must be the address of our server');
if (paymentSecret.length < 16 || outsideSecret.length < 16) throw new Error('PAYMENT_SECRET and OUTSIDE_SECRET must have at least 16 characters');
// With one secret for both, what our worker sends could be sent back to our server as a payment message.
if (paymentSecret === outsideSecret) throw new Error('PAYMENT_SECRET and OUTSIDE_SECRET must be different');

const server = buildOutside({ serverUrl, paymentSecret, outsideSecret, allowedHosts: readAllowedHosts(process.env) });
server.listen(Number(PORT), HOST);
await once(server, 'listening');
console.log(`the simulated outside world is listening on port ${PORT}`);
