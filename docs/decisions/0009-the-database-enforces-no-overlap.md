# 0009: The database enforces that no berth is sold twice

- **Date:** 2026-12-23
- **Gate:** 1
- **Status:** accepted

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

The code picks the first free berth, by coach and then berth number. Coaches are sorted as text, so S10 comes before S2.

If another buyer is taking the same berth at that moment, PostgreSQL waits for that sale to finish. If it is saved, our
insert is left out (`ON CONFLICT DO NOTHING`), and the client gets 409 `just_sold` and can try again. If it is undone,
ours goes through. Whether the server retries by itself is a Gate 2 decision.

The rule needs PostgreSQL's own `btree_gist` extension, which lets one index compare run and berth numbers as well as ranges.

Tried first: a plain insert, refused with an error. Two buyers of the same berth could then wait for each other until
PostgreSQL ended one of them, and that client got a 500. No berth was sold twice, but buyers were turned away for no reason.
Known limit: a transaction that books several berths could still run into this. Today every request books one.

## Akshay's reasoning

> Two protections

The rule in the database stays in any case. Gate 2 tests a lock on top of it, which would let buyers of one berth take turns,
and compares it with other ways. Whichever way wins, a mistake in it cannot sell a berth twice.

A lock alone was considered first. It works only if every piece of code remembers it, and nothing reports a
forgotten one.

## What would change my mind

Measurements in Gate 2 show that the constraint costs more than a lock would, and the property test proves the
alternative just as safe.
