# 0008: Sold segments are stored as a range

- **Date:** 2026-12-23
- **Gate:** 1
- **Status:** accepted

## Question

A train with stops A, B, C and D has three segments: A-B, B-C and C-D. The same berth can be sold from A to B and again
from B to D. How do we store which part of the journey is sold?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| One range per booking, such as `[0,2)` | Needs a special index type (GiST), which is slower to update than an ordinary one | People get range ends wrong: `[0,2)` and `[2,3)` touch but do not overlap | Time to book as bookings grow; time to find a free berth |
| One row per booked segment | A 20-segment journey writes 20 rows, and cancelling touches 20 | A booking could be left with only some of its rows | Rows written per booking; same timings |
| One number per berth, with a bit per segment | The smallest and fastest to check | Every sale rewrites the same row, and the number does not say who holds what | Waiting time when buyers want the same berth |

## Decision

One range per booking. Stops are numbered from 0, and a journey from stop 0 to stop 2 is `[0,2)`: it includes the start
and leaves out the end, so the next passenger can board where this one gets off. One booking is one row, so it cannot be
half written. The gap between bookings on a berth can be seen by reading the rows.

## Akshay's reasoning

> Never half saved

One booking is one row, so it is there completely or not at all. Several rows can be saved together as well, in one
transaction, but then every piece of code that books or cancels has to get that right.

## What would change my mind

In Gate 2 or Gate 4, updating the range index, rather than waiting for other buyers, is what limits bookings per second.
Then one row per segment, with an ordinary unique index, is the next thing to try.
