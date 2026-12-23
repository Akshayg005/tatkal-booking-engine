# State

**Gate 1, in progress.** The code is built and tested. Akshay's decisions and his sign-off for Gates 0 and 1 are still open.

## Done

- Working agreement, subagents and hooks.
- Decision records 0001 to 0007, and the spec.
- Tooling, the server with its health check, the one-command start, the CI workflow and the README.
- Reports from adversary, reviewer, docs-scout and security-auditor, and fixes for what they found.
- CI is green on GitHub, and the reviewer followed the README from a fresh clone without problems.
- Gate 1: tables and migrations, a database user with few rights, separate test databases, and booking, reading and cancelling.
- Gate 1 demos: 5,000 random sequences (125,000 steps) without a double sale; the query plan with and without the index;
  the overlap rule removed in a throwaway copy.
- Gate 1 fixes for what adversary, reviewer and security-auditor found. The main one: buyers racing for one berth no longer get a 500.

## Next

- **Akshay decides:** decision records 0008 to 0012 are provisional picks by Claude, made so that work could continue. Changing
  one means reworking the code behind it.
- security-auditor re-tests SEC-013, 014, 016, 017, 019 and 021, and adversary attacks the fixes.
- Gate 0 and Gate 1 sign-off by Akshay.

## To settle in later gates

- **Gate 2, retries:** when two buyers pick the same berth, one gets 409 `just_sold` even if other berths are free. In a rush,
  everyone picks the same first berth.
- **Gate 2, lost answers (SEC-013):** a berth can be sold without its buyer learning the id, because the client hung up or because
  saving took longer than our 2.5-second limit. PostgreSQL's own 2-second limit does not cover the save. The buyer tries
  again and gets a second berth.
- **Gate 2, request headers:** routes check the address, the query string and the body, but not headers. Settle this before retries use
  a header, such as an idempotency key.
- **Gate 2, deadlocks:** a transaction that books several berths could still run into one (0009). PostgreSQL's report on who waited
  for whom is hidden by our log settings (`log_error_verbosity` in compose.yaml), so change them while studying it.
- **Gate 4, finding a berth:** on a nearly full train the search looks at every sold berth first. In the query plan demo, on a train
  with 720 berths, that was 719 of them.
- **Gate 4, overload:** when all 10 database connections stay busy for 2 seconds, the requests that are waiting get a 500. They should
  get a clear "busy, try again".
- **Gate 4, limits per user (SEC-018):** one client can take every berth on a train.
- **Gate 6, sign-in (SEC-017):** anyone who has a booking's id can read and cancel it.
- **Before deploying:** the database passwords are public in compose.yaml (SEC-020), and nothing decides yet how long passengers' names
  are kept (SEC-018).
- **Numbers in requests:** nothing converts text from an address into a number, so ids and dates are text (0010). Give every number
  in a body a maximum, because JSON rounds huge ones.
- **Gate 4, health under load:** `/health` shares the pool with bookings, so it reports the database as down when the pool is
  only busy (SEC-003).
- **Gate 4, client addresses:** every client is logged with Docker's own address, so limits per address need `trustProxy` first (SEC-015).
- **Gate 4, logs:** a flood of short requests can still push out older log lines (SEC-009). Needs rate limits, and storage outside the container.
- **Gate 4, caching:** consider a Redis cache that answers queries while the database restarts. Holds and bookings (I1) must not
  be sold from a cache.
