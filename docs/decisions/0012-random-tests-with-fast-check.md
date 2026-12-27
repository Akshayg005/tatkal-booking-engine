# 0012: Random booking tests with fast-check

- **Date:** 2026-12-24
- **Gate:** 1
- **Status:** accepted

## Question

Gate 1 must survive thousands of random book-and-cancel sequences. What generates them?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Our own generator, started from a printed seed | About 10 lines | A failure can be a long sequence that a person must shorten by hand | How long it takes to understand a failure |
| fast-check, a property testing package | A development dependency, and a new style to learn | Shortening a failure reruns it many times, which is slow against a real database | Same |

## Decision

fast-check, as a development dependency: it never reaches the running server. It replaces the generator of our own that Gate 1
started with. What the test checks stays the same: every answer is compared with a simple model kept in memory, and after
every sequence a separate query, which does not trust the constraint, looks for overlaps.

`npm test` runs 200 sequences of 1 to 50 steps. For thousands: `npm run test:invariants -- 5000`. A failure prints a seed and a
path, and `npm run test:invariants -- 1 <seed> <path>` repeats its shortest sequence.

## Akshay's reasoning

> Better at finding cases

Many projects have improved how it picks values, so it may try cases that we would not think of. It also cuts a failing
sequence down to the steps that matter.

## What would change my mind

Shortening a failure against the real database takes minutes, or the package gets in the way of tests where many buyers act
at the same moment.
