# Spec

Agreed with Akshay in the Gate 0 interview on 2026-12-23. Changing anything here needs a decision record.

## Invariants

- **I1.** No berth is sold twice for overlapping segments.
- **I2.** A hold either expires or converts to a booking, exactly once.
- **I3.** One payment confirms at most one booking; a retried request never books twice.
- **I4.** The waitlist is promoted first-in, first-out. (What this means when only part of a journey is free is provisional, see
  [0020](decisions/0020-waitlist-first-who-fits.md).)
- **I5.** Every number in the README can be reproduced with one command.
- **I6.** A payment that arrives after its hold has expired is always refunded, and never confirms a booking.
  ([0001](decisions/0001-late-payments-are-refunded.md))

| Invariant | Named tests |
|---|---|
| I1, one buyer at a time | In [invariants.test.ts](../tests/invariants.test.ts): "I1, I2, I3, I4, I6: random holds, payments, expiries and cancellations never sell a berth twice, skip nobody in line, and lose no payment", "I1: a paid berth stays taken, for the search as well" and "I1: the database refuses an overlapping sale even if our code asks for it". In [bookings.test.ts](../tests/bookings.test.ts): "I1: a berth is sold again only for segments that do not overlap" |
| I1, buyers at the same moment | In [bookings.test.ts](../tests/bookings.test.ts): "I1: when another sale of the last berth finishes first, the slower buyer hears that it is sold out". In [races.test.ts](../tests/adversarial/races.test.ts): "I1: bookings racing with repeated cancellations never sell a berth twice, and every answer is true". In [waiting-buyers.test.ts](../tests/adversarial/waiting-buyers.test.ts): "I1: when a sale is undone, the buyers who waited for it share the berth, and every answer is true". `npm run bench` adds heavier races |
| I2 | All tests in [holds.test.ts](../tests/holds.test.ts) and [payments.test.ts](../tests/payments.test.ts) whose name starts with "I2", and the random test above. Most of them end overdue holds directly in the database. In [worker.test.ts](../tests/worker.test.ts), "I2, I6: a payment that races with the worker either confirms, or the hold expires and the money goes back" and "I2: classes whose holds cannot be ended never hold up the other trains, and are ended once that is possible again" use the real worker |
| I4 (provisional, see [0020](decisions/0020-waitlist-first-who-fits.md)) | All tests in [waitlist.test.ts](../tests/waitlist.test.ts) and [adversarial/waitlist.test.ts](../tests/adversarial/waitlist.test.ts) whose name contains "I4", and the random test above, which compares every promotion with a simple model of the line. In [worker.test.ts](../tests/worker.test.ts): "I4: whoever gets a berth from the waitlist is told until when to pay for it" |
| I3, retried requests | All tests in [repeats.test.ts](../tests/repeats.test.ts) and [adversarial/repeats.test.ts](../tests/adversarial/repeats.test.ts) whose name starts with "I3" |
| I3, payments | All tests in [payments.test.ts](../tests/payments.test.ts) whose name starts with "I3", and the random test above |
| I6 | All tests in [payments.test.ts](../tests/payments.test.ts) with "I6" in their name, and the random test above: every payment is used, or its refund is written down. All tests in [worker.test.ts](../tests/worker.test.ts): a refund that is written down is sent until the provider says yes, and a payment is never both used and refunded |
| I5 | No test. Each measured number in the README has its command beside it, and is in [BENCHMARKS.md](BENCHMARKS.md) with the commit and the runs that do not count |

`npm test` runs all of them, with 200 random sequences. `npm run test:invariants -- 5000` runs 5,000.

`npm run chaos` checks I1, I2, I3, I4 and I6 in the data after servers, workers and PostgreSQL were killed many times in the middle of their work.
[chaos-check.test.ts](../tests/chaos-check.test.ts) proves that each of its rules notices a broken row. The kills come at random moments, so the run
finds damage that lasts, but can miss a gap of a millisecond or a rare race. The tests above aim at those directly. Killing PostgreSQL is
also not the same as a power cut, because the operating system keeps what was already written.

## Target numbers

Goals, with what was measured for them ([BENCHMARKS.md](BENCHMARKS.md)).

| Target | Value | Checked at | Measured | Record |
|---|---|---|---|---|
| Violations of any invariant | Zero, always | Every gate | None in any run of [BENCHMARKS.md](BENCHMARKS.md) | |
| Simulated users in the opening minute | 100,000 | Gate 4 | 100,000 | PLAN.md |
| Hold requests from admitted users, slowest 1 in 100 | Answered within 0.5 seconds | Gate 4 | 0.40, 0.46 and 0.51 seconds: kept in two of three runs. It does not cover the time in line before, which was about 6 minutes for the slowest 1 in 100 | [0006](decisions/0006-laptop-and-half-second-target.md) |
| Failed requests when an instance is killed | Under 1% | Gate 5 | Not yet | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| Recovery after an instance is killed | Within 10 seconds | Gate 5 | Not yet | [0007](decisions/0007-versions-linter-and-failure-targets.md) |

## Hardware and load

One laptop: Intel Core i5-1155G7, 8 logical cores, 15.8 GB of RAM, Windows 11, with PostgreSQL in Docker Desktop.
The load tool, the server and the database share it. All load is simulated, and the README must say both.

## Not decided yet

- What happens to people who are still on the waitlist when the train leaves. Today they stay `waiting`.
- How long a hold lasts. Provisionally five minutes ([0016](decisions/0016-holds-with-a-deadline.md)).
- Whether a journey that has already started can still be booked or cancelled. Today the service does not check.
