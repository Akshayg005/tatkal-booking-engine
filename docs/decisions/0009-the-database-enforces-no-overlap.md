# 0009: The database enforces that no berth is sold twice

- **Date:** 2026-12-23
- **Gate:** 1
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

I1 says that no berth is sold twice for overlapping segments. Who makes sure of it: our code, or the database?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| The database, with an exclusion constraint | Every booking pays for the check; the rule is written in SQL | The code must handle being refused | Time added per booking |
| Our code: look first, then book | Nothing extra in the database | Two buyers look at the same moment, both see the berth free, and both get it. A script or a second server skips the check | Double sales under load |
| Our code, under a lock | Buyers wait for each other | One forgotten lock anywhere breaks the promise without any error | Waiting time; double sales |

## Decision

The database. `bookings` has an exclusion constraint: two active bookings of the same berth on the same run can never have
overlapping ranges, whichever program writes them. Our code still looks for a free berth first, but only to choose one.
The database has the last word.

The code picks the first free berth, in coach and berth order. If the database refuses because someone else was faster,
the client gets 409 and can try again. Whether the server retries by itself is a Gate 2 decision.

## Akshay's reasoning

Not given yet.

## What would change my mind

Measurements in Gate 2 show that the constraint costs more than a lock would, and the property test proves the
alternative just as safe.
