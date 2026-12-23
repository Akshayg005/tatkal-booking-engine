# State

**Gate 0, in progress**

## Done

- Working agreement, subagents and hooks.
- Decision records 0001 to 0007, and the spec.
- Tooling, the server with its health check, the one-command start, the CI workflow and the README.
- Reports from adversary, reviewer, docs-scout and security-auditor, and fixes for what they found.

## Next

- Get CI green on GitHub.
- Security-auditor re-tests its findings; reviewer follows the README from a fresh clone.

## To settle in later gates

- **Gate 1, database users:** the server logs in as a superuser. Use an owner for migrations and a limited user for the app (SEC-002).
- **Gate 1, test database:** tests share the `booking` database with the running app. Give them their own.
- **Gate 1, id type:** values in an address always arrive as text, and nothing converts them, so an integer path or query
  value is rejected today. Decide how they are converted. Give every number in a body a maximum, because JSON rounds huge ones.
- **Gate 4, health under load:** `/health` shares the pool with bookings, so it reports the database as down when the pool is
  only busy (SEC-003).
- **Gate 4, caching:** consider a Redis cache that answers queries while the database restarts. Holds and bookings (I1) must not
  be sold from a cache.
