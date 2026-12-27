# 0013: Buyers race on the database rule, and the loser tries again

- **Date:** 2026-12-27
- **Gate:** 2
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

Many buyers want a berth on the same train at the same moment. The rule in the database stays in every case (0009), so none of
the options can sell a berth twice. What do the buyers do before they reach that rule?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Rule and retry: look, book, and look again if the rule refuses | Work is thrown away for every lost race | Everybody picks the same berth, and only one of them gets it per round | Lost tries; slowest 1% |
| Lock the train run: buyers of one train on one day take turns | A transaction with extra messages, and the server's user needs the right to change `runs` | The whole train waits for the slowest buyer. A lock that is forgotten somewhere is not noticed | Bookings per second on one train |
| Lock one berth, and skip berths that others have locked | The server's user needs the right to change `berths` | A berth that is locked for one day looks taken on every other day too. "Nothing found" may only mean "all locked" | Lost tries; wrong "sold out" answers |
| Version number per train run: book only if nobody else has booked since the look | A second write per booking, and the same right on `runs` | Sales of different berths clash as well, because they share the number | Lost tries |
| Serializable transactions: PostgreSQL undoes one of two transactions that could not have run one after the other | Every transaction is tracked, and every one must be ready to run again | It undoes transactions that did not really clash | Transactions undone |

## Decision

Rule and retry. It is one statement, so there is no transaction that can stay open, and the server's user needs no new
rights. The rule already does the checking, so nothing else has to be remembered. How the retry works is in 0014.

The other four are built only in `bench/`, and race under the same conditions: `npm run bench`. The results are in
[BENCHMARKS.md](../BENCHMARKS.md).

Node runs our code on one thread, but that does not prevent races. While one request waits for the database, others go on, so
two requests can both have looked before either of them has booked.

## Akshay's reasoning

Not given yet.

## What would change my mind

In the benchmark another option books clearly more per second, or its slowest 1% is clearly faster, without extra failures.
