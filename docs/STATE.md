# State

**Gate 0, in progress**

## Done

- Bootstrap: working agreement, subagents, hooks and docs files created.
- Decision interview: records 0001 to 0007, SPEC.md agreed.
- Package APIs confirmed by docs-scout.
- Built: tooling, server with health check, one-command start, CI workflow, README.

## Next

- Get CI green on GitHub.
- Demos, attack, exit checks.

## Ideas parked for later gates

- Gate 4, caching: Akshay suggested a Redis cache that answers queries while the database restarts. To weigh then: which
  answers may be stale, and why holds and bookings (I1) must not be sold from a cache.

## Waiting on Akshay

- An empty GitHub repository, and a push by Akshay, so CI can run.
