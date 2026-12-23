# 0011: Plain SQL migrations, two database users, and a test database

- **Date:** 2026-12-23
- **Gate:** 1
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

How do changes to the tables reach every copy of the database, and with which rights does the server work?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Numbered SQL files and a small runner of our own | About 50 lines to write and test | A bug in the runner is our bug | Whether two runners at once, or a failing file, leave the tables half changed |
| A migration package | A dependency to follow and update | Its conventions hide what runs | Same |
| Files that PostgreSQL's Docker image runs when it creates the database | Nothing to write | They run only once, so a second change never arrives | Not worth measuring |

## Decision

Numbered SQL files in `migrations/`, applied in order by our own runner. All new files run in one transaction, so they apply
completely or not at all, and a lock stops two runners from working at once. A file that has been applied is never edited:
the runner compares checksums and refuses.

A file cannot contain `COMMIT`, which would end that transaction halfway: the runner makes PostgreSQL refuse it.
`CREATE INDEX CONCURRENTLY` does not work in a migration either, because it cannot be part of a transaction.

- **Two users.** Migrations run as the owner. The server logs in as `booking_app`, which can only read and write the
  rows it needs, and cannot change tables. This closes SEC-002.
  Its password is set in a step of its own before the tables, because users belong to the whole PostgreSQL server and not
  to one database. It may write `cancelled_at`, so a trigger makes sure that a cancelled booking stays cancelled.
- **Separate test databases.** Tests use `booking_test` and `booking_test_races`, so they never touch what the running
  server shows.
- Migrations run as a separate step before the server starts, so the server never knows the owner's password.

## Akshay's reasoning

Not given yet.

## What would change my mind

We need something the runner cannot do, such as building an index without blocking bookings on a live service.
