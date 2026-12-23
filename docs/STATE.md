# State

**Gate 0, in progress**

## Done

- Working agreement, subagents and hooks.
- Decision records 0001 to 0007, and the spec.
- Tooling, the server with its health check, the one-command start, the CI workflow and the README.
- Reports from adversary, reviewer, docs-scout and security-auditor, and fixes for what they found.
- CI is green on GitHub.

## Next

- Reviewer follows the README from a fresh clone.
- Gate 0 sign-off by Akshay. Gate 1 work starts in the meantime, at his request.

## To settle in later gates

- **Gate 1, database users:** the server logs in as a superuser. Use an owner for migrations and a limited user for the app (SEC-002).
- **Gate 1, test database:** tests share the `booking` database with the running app. Give them their own.
- **Gate 1, before the first real route:** answers sent as text, a buffer or a stream skip the check for undeclared fields (SEC-014).
- **Gate 1, id type:** values in an address always arrive as text, and nothing converts them, so an integer path or query
  value is rejected today. Decide how they are converted. Give every number in a body a maximum, because JSON rounds huge ones.
- **Gate 4, health under load:** `/health` shares the pool with bookings, so it reports the database as down when the pool is
  only busy (SEC-003).
- **Gate 4, client addresses:** every client is logged with Docker's own address, so limits per address need `trustProxy` first (SEC-015).
- **Gate 4, logs:** a flood of short requests can still push out older log lines (SEC-009). Needs rate limits, and storage outside the container.
- **Gate 4, caching:** consider a Redis cache that answers queries while the database restarts. Holds and bookings (I1) must not
  be sold from a cache.
