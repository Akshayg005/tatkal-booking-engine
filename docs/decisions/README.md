# Decision records

One file per decision, named `NNNN-short-title.md` and numbered from `0001`.
No code is written for a decision before its record exists.

## Template

```markdown
# NNNN: Title

- **Date:**
- **Gate:**
- **Status:** provisional, accepted, or superseded by NNNN

## Question

## Options

For each of the 2-3 options: cost, failure mode, and what we would measure.

## Decision

## Akshay's reasoning

## What would change my mind
```

## Index

- [0001: A payment that arrives after its hold expired is refunded](0001-late-payments-are-refunded.md)
- [0002: TypeScript](0002-typescript.md)
- [0003: Fastify](0003-fastify.md)
- [0004: Raw SQL with pg](0004-raw-sql-with-pg.md)
- [0005: Node's built-in test runner](0005-node-test-runner.md)
- [0006: Measure on one laptop, with a 0.5 second target](0006-laptop-and-half-second-target.md)
- [0007: Versions, linter and failure targets](0007-versions-linter-and-failure-targets.md)
- [0008: Sold segments are stored as a range](0008-sold-segments-as-a-range.md)
- [0009: The database enforces that no berth is sold twice](0009-the-database-enforces-no-overlap.md)
- [0010: Booking ids are UUIDs made by the database](0010-booking-ids.md)
- [0011: Plain SQL migrations, two database users, and a test database](0011-migrations-and-database-users.md)
- [0012: Random booking tests with fast-check](0012-random-tests-with-fast-check.md)
- [0013: Buyers race on the database rule, and the loser tries again](0013-races-rule-and-retry.md)
- [0014: After a lost race, the server tries a random free berth for up to one second](0014-retry-with-a-random-free-berth.md)
- [0015: Every booking request carries a key, which is stored on the booking](0015-idempotency-key-on-the-booking.md)
- [0016: A hold is a booking with a deadline of five minutes, and a worker ends it](0016-holds-with-a-deadline.md) (provisional)
- [0017: Payment messages are signed, and each payment is stored once](0017-payment-messages.md) (provisional)
- [0018: Events are saved with the change they report, in an outbox](0018-events-through-an-outbox.md) (provisional)
- [0019: The outbox is also the job queue, and one worker program empties it](0019-jobs-in-a-postgresql-table.md) (provisional)
- [0020: A freed berth goes to the first in line whose whole journey fits](0020-waitlist-first-who-fits.md) (provisional)
- [0021: The rush is made by our own load tool, which sends at fixed times](0021-own-load-tool.md) (provisional)
- [0022: In the rush, a waiting room lets people in by number](0022-waiting-room.md) (provisional)
- [0023: The server remembers "sold out" in its own memory, and never a free berth](0023-what-is-cached.md) (provisional)
- [0024: One server process, and database connections of their own for each kind of work](0024-one-process-and-separate-pools.md) (provisional)
- [0025: Several servers share one line, kept in one row of PostgreSQL](0025-one-line-for-several-servers.md) (provisional, not built yet)
- [0026: HAProxy spreads the requests over three servers](0026-a-load-balancer-in-front.md) (provisional, not built yet)
- [0027: Messages to passengers go through NATS, refunds do not](0027-messages-through-a-broker.md) (provisional, not built yet)
- [0028: When there is too much to do, the least important work is given up first](0028-what-is-given-up-first.md) (provisional, not built yet)
