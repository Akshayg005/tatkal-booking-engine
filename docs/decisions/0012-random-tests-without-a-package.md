# 0012: Random booking tests with a small generator of our own

- **Date:** 2026-12-23
- **Gate:** 1
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

Gate 1 must survive thousands of random book-and-cancel sequences. What generates them?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Our own generator, started from a printed seed | About 10 lines | A failure can be a long sequence that a person must shorten by hand | How long it takes to understand a failure |
| fast-check, a property testing package | A development dependency, and a new style to learn | Shortening a failure reruns it many times, which is slow against a real database | Same |

## Decision

Our own generator. Every run prints its seed, and the same seed repeats exactly the same sequence. After every sequence,
the test looks for overlaps with a separate query that does not trust the constraint, and compares the result with a
simple model kept in memory.

## Akshay's reasoning

Not given yet.

## What would change my mind

A failing sequence takes more than a few minutes to understand because it is too long.
