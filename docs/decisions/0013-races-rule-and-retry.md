# 0013: Buyers race on the database rule, and the loser tries again

- **Date:** 2026-12-27
- **Gate:** 2
- **Status:** accepted

## Question

Many buyers want a berth on the same train at the same moment. The rule in the database stays in every case (0009), so none of
the options can sell a berth twice. What do the buyers do before they reach that rule?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Rule and retry: look, book, and look again if the rule refuses | Work is thrown away for every lost race | Everybody picks the same berth, and only one of them gets it per round | Lost tries; slowest 1% |
| Lock the train run: buyers of one train on one day take turns | Buyers of one train wait for each other, even when they want different berths | The whole train waits for the slowest buyer. A lock that is forgotten somewhere is not noticed | Bookings per second on one train |
| Lock one berth, and skip berths that others have locked | The server's user needs the right to change `berths` | A berth that is locked for one day looks taken on every other day too. "Nothing found" may only mean "all locked". Not safe without the rule: a buyer can get the lock just after a sale that their look did not see | Lost tries; wrong "sold out" answers |
| Version number per train run: book only if nobody else has booked since the look | A second write per booking, and the server's user needs the right to change `runs` | Sales of different berths clash as well, because they share the number | Lost tries |
| Serializable transactions: PostgreSQL undoes one of two transactions that could not have run one after the other | Every transaction is tracked, and every one must be ready to run again | It undoes transactions that did not really clash | Transactions undone |

## Decision

Rule and retry. It is one statement, so there is no transaction that can stay open, and the server's user needs no new
rights. The rule already does the checking, so nothing else has to be remembered. How the retry works is in 0014.

The other four are built only in `bench/`, and race under the same conditions: `npm run bench`. The results are in
[BENCHMARKS.md](../BENCHMARKS.md).

**The price.** In two runs, the lock on one berth sold 17% and 3% more berths per second, and its buyers needed fewer tries (1.2
instead of 1.5). The same way moved by up to 16% between the runs, so the real gap is uncertain. The other three were clearly slower.

**Measured again in Gate 4 (2027-01-01).** The decision above has not changed through this.

- **The order depends on how many processor cores the database has.** Since 2026-12-29 it has 2, and there the lock on the train run sold the most: 149 berths a second, the lock on one berth 121, and our rule 109. Without that limit, on the same day and with the same code, the old
  order came back: 142, 382 and 355. One run each, with 40 buyers at once ([BENCHMARKS.md](../BENCHMARKS.md#7-the-race-for-berths-with-the-holds-of-gate-3)).
- **Through the whole server there was no difference by our rule for gains** (all three runs better, and by at least 20%). The server has 8 connections for sales, and the waiting room lets people in one after the other. With 200 people let in a second, 99 of 100 had their answer within 540, 889 and 1,048 ms
  with the rule, and within 412, 549 and 765 ms with a lock on one berth in memory. For two of the three seeds the lock was faster, and for one it was slower. The train was full after 11 to 12 seconds either way, and no buyer heard "just sold". The form with the lock is not in the repository, so these numbers
  cannot be measured again by a command, and are not in BENCHMARKS.md.
- **Not measured:** the lock on the train run through the whole server.

Node runs our code on one thread, but that does not prevent races. While one request waits for the database, others go on, so
two requests can both have looked before either of them has booked.

## Akshay's reasoning

> Nobody should be sent away from a berth just because someone else is still trying for it. Whoever's sale is saved first gets it.

With a lock on one berth, buyers pass over a berth that somebody else is trying for, even if that sale then fails. With the rule,
the second buyer waits until the first sale is over, and gets the berth if that sale was not saved. The lock's small lead was known
when this was decided.

## What would change my mind

The two fastest ways race again in the Gate 4 rush, through the whole server. If the lock on one berth then sells clearly more berths
per second, or its slowest 1% is clearly faster, without extra failures, the server switches to it. It would be a lock in memory for
one berth on one day: that needs no new right, and does not hide the berth on other days. It must look again once it has the lock. This form was raced in Gate 4: see above.
