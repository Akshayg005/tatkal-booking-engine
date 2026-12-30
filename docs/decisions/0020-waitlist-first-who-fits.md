# 0020: A freed berth goes to the first in line whose whole journey fits

- **Date:** 2026-12-29
- **Gate:** 3
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

Promoting first-in, first-out (I4) is simple if everybody wants the whole trip. Here Ravi waits first, for stops 0 to 3, and Meera
is behind him, for stops 1 to 2. Berth 7 becomes free, but only from stop 1 to 2. Who gets it?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| The first who fits: Meera, because Ravi cannot use it | The queue is searched from the front | A long journey can wait for ever while short ones pass by | People passed over; empty berths |
| Strictly the first: nobody, until Ravi can be served | Simplest | The berth stays empty, although somebody wants it | Empty berths while people wait |
| A queue for every pair of stations | Many short queues | It is not clear which queue goes first, so "first" loses its meaning | Same |

## Decision

The first who fits. I4 then means: **a freed berth never goes to somebody while an earlier person, for the same train, day and
class, could have used it.** New buyers come after everybody who is waiting.

- **Joining:** `POST /bookings` with `"waitlist": true`. If the train is sold out, the row is saved with the status `waiting` and no
  berth. Id, key and cancelling work as for any booking.
- **Promotion is part of freeing.** Cancelling or expiring a booking gives its berth to the next person in the same transaction, so
  nobody sees it free in between. One freed berth can serve several short journeys.
- **One at a time.** Joining and freeing take turns, with a lock for each train run and class. Otherwise somebody could join just
  after the worker looked at an empty queue, and wait while a berth is free. The lock is a statement of its own, because a statement
  sees only what was saved before it started: the look must start after the wait. Ordinary buyers do not take this lock.
  It is a row in the table `lines` that only the owner of the tables may lock, so nobody can keep it beyond a transaction. Rows of `lines` must never be
  deleted while their run can still be booked: a turn that is taken at that very moment would lock nothing.
  The look after the wait makes one list of the taken berths ([0014](../../migrations/0014-joining-with-one-list.sql)), because everybody behind waits for it. Why that matters is in [0024](0024-one-process-and-separate-pools.md).
  The comments in the migrations 0008 and 0010 say that the function with the look must not be in `LANGUAGE sql`. That is too strict: it must only not
  be `STABLE`, because every statement of a `VOLATILE` function sees what was saved before it, in `LANGUAGE sql` too
  ([docs](https://www.postgresql.org/docs/18/xfunc-volatility.html)). Applied migrations are not edited, so the correction is here.
- **The length of the line does not matter**, also when PostgreSQL has not counted it yet ([0013-find-by-id.sql](../../migrations/0013-find-by-id.sql)). The search asks an index for the first person of every journey that the train offers (190 with 20 stops), and takes the
  earliest of those who fit. Reading the line from the front took too long: with thousands in line, ending 100 holds passed the limit of 2 seconds.
- **The database does both by itself,** in triggers, so it does not matter whether the server cancels or the worker expires. Giving out the berth runs
  with the owner's rights: neither `booking_app` nor `booking_worker` may do it, and nobody can call that function directly (0011).
- **An ordinary buyer can be faster** at a part of the berth that was free all along. Then the promotion looks again for somebody who still fits.
  If the two wait for each other, PostgreSQL notices that after a second, and the promotion tries again once. A second time undoes the whole cancellation,
  because the server gives up after 2 seconds anyway. The same request then works.
- **The place in line** is a number, given out under that lock. A clock could give two people the same time.
- **A promoted person gets a hold,** not a booking, and a message (0018). They have 30 minutes to pay, because they may not be
  looking at their phone. If they do not pay, the berth goes to the next one, and they are out of the line.

## Akshay's reasoning

Not given yet.

## What would change my mind

People with long journeys are passed over many times, or berths stay unpaid for the 30 minutes too often. Paying when joining, with
a refund for everybody who is never promoted, would solve the second one.
