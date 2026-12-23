# State

**Gate 0, in progress**

## Done

- Bootstrap: working agreement, subagents, hooks and docs files created.
- Decision interview: records 0001 to 0007, SPEC.md agreed.
- Package APIs confirmed by docs-scout.

## Next

- Build in steps: one-command start, CI. Tooling and server are done.
- Demos, attack, exit checks.

## Ideas parked for later gates

- Gate 4, caching: Akshay suggested a Redis cache that answers queries while the database restarts. To weigh then: which
  answers may be stale, and why holds and bookings (I1) must not be sold from a cache.

## Waiting on Akshay

- Docker Desktop running, before the one-command start is built.
- An empty GitHub repository, and a push by Akshay, so CI can run.
