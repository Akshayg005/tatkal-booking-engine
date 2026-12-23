# Spec

Agreed with Akshay in the Gate 0 interview on 2026-12-23. Changing anything here needs a decision record.

## Invariants

- **I1.** No berth is sold twice for overlapping segments.
- **I2.** A hold either expires or converts to a booking, exactly once.
- **I3.** One payment confirms at most one booking; a retried request never books twice.
- **I4.** The waitlist is promoted first-in, first-out.
- **I5.** Every number in the README can be reproduced with one command.
- **I6.** A payment that arrives after its hold has expired is always refunded, and never confirms a booking.
  ([0001](decisions/0001-late-payments-are-refunded.md))

From Gate 1 onward, each invariant lists the named tests that check it.

## Target numbers

Goals, not measurements. Nothing has been measured yet.

| Target | Value | Checked at | Record |
|---|---|---|---|
| Violations of any invariant | Zero, always | Every gate | |
| Simulated users in the opening minute | 100,000 | Gate 4 | PLAN.md |
| Hold requests from admitted users, slowest 1 in 100 | Answered within 0.5 seconds | Gate 4 | [0006](decisions/0006-laptop-and-half-second-target.md) |
| Failed requests when an instance is killed | Under 1% | Gate 5 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| Recovery after an instance is killed | Within 10 seconds | Gate 5 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |

## Hardware and load

One laptop: Intel Core i5-1155G7, 8 logical cores, 15.8 GB of RAM, Windows 11, with PostgreSQL in Docker Desktop.
The load tool, the server and the database share it. All load is simulated, and the README must say both.

## Not decided yet

- How long a hold lasts (Gate 3).
- How database schema changes are run (Gate 1).
