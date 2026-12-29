# 0011: Plain SQL migrations, two database users, and a test database

- **Date:** 2026-12-23
- **Gate:** 1
- **Status:** accepted

## Question

How do changes to the tables reach every copy of the database, and with which rights does the server work?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Numbered SQL files and a small runner of our own | About 90 lines to write and test | A bug in the runner is our bug | Whether two runners at once, or a failing file, leave the tables half changed |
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
- **A third user since Gate 3.** The worker (0019) logs in as `booking_worker`, with a password of its own. It can read what it needs, let holds expire
  once they are over, and work through the jobs. The right to change a status would cover every step, so a trigger refuses it all others.
  In return `booking_app` can no longer change a job once it is written.
- **What the database does by itself,** because either user could be taken over: cancelling a paid booking always writes its refund and a message, and a
  payment is never both used and refunded. A freed berth goes to the waitlist (0020). These rules look at what others did while they waited, which needs
  PostgreSQL's normal mode (`read committed`), so these steps are refused in every other. That includes `read uncommitted`, which PostgreSQL treats as the
  normal one, so refusing it is only strict, not necessary.
- **Two functions run with the owner's rights.** `lock_payment`, because locking a row needs more than reading it. It does nothing but lock. And
  `give_to_the_line`, because neither user may give out berths. Inside it, the trigger that limits the worker sees the owner and not the worker. That is
  safe because it is a trigger function: nobody can call it, and it runs only after a berth was freed.
- **Separate test databases.** Tests use `booking_test` and `booking_test_races`, so they never touch what the running
  server shows.
- Migrations run as a separate step before the server starts, so the server never knows the owner's password.

## Akshay's reasoning

> Small enough to own

About 90 lines can be read and tested completely. `node-pg-migrate` was looked at as the alternative: many projects have proven
it, and it takes a lock too. We would still need code of our own for the password of `booking_app` and for safe error
messages, and we found no check there for a file that was edited after it was applied. What we accept: a mistake in our runner is ours
to find. The reviews of Gate 1 found several, now fixed and tested.

## What would change my mind

We need something the runner cannot do, such as building an index without blocking bookings on a live service.
