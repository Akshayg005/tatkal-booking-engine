# State

**Gate 1, in progress.** Gate 0 is built and its checks passed. Akshay's sign-off for Gate 0 is still open.

## Done

- Working agreement, subagents and hooks.
- Decision records 0001 to 0007, and the spec.
- Tooling, the server with its health check, the one-command start, the CI workflow and the README.
- Reports from adversary, reviewer, docs-scout and security-auditor, and fixes for what they found.
- CI is green on GitHub, and the reviewer followed the README from a fresh clone without problems.
- Gate 1: tables and migrations, a database user with few rights, a separate test database, and booking, reading and cancelling.
- Gate 1 demos: 5,000 random sequences (125,000 steps) without a double sale; the query plan with and without the index;
  the overlap rule removed in a throwaway copy.

## Next

- **Akshay decides:** decision records 0008 to 0012 are provisional picks by Claude, made so that work could continue. Changing
  one means reworking the code behind it.
- adversary, reviewer and security-auditor check the Gate 1 code.
- Gate 0 and Gate 1 sign-off by Akshay.

## To settle in later gates

- **Gate 2, retries:** when two buyers pick the same berth, one gets 409 `just_sold` even if other berths are free. In a rush,
  everyone picks the same first berth.
- **Gate 4, finding a berth:** on a nearly full train the search looks at every sold berth first, 720 in the demo.
- **Gate 6, sign-in:** anyone who has a booking's id can read and cancel it.
- **Numbers in requests:** nothing converts text from an address into a number, so ids and dates are text (0010). Give every number
  in a body a maximum, because JSON rounds huge ones.
- **Gate 4, health under load:** `/health` shares the pool with bookings, so it reports the database as down when the pool is
  only busy (SEC-003).
- **Gate 4, client addresses:** every client is logged with Docker's own address, so limits per address need `trustProxy` first (SEC-015).
- **Gate 4, logs:** a flood of short requests can still push out older log lines (SEC-009). Needs rate limits, and storage outside the container.
- **Gate 4, caching:** consider a Redis cache that answers queries while the database restarts. Holds and bookings (I1) must not
  be sold from a cache.
