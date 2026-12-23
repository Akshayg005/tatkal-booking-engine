# 0006: Measure on one laptop, with a 0.5 second target

- **Date:** 2026-12-23
- **Gate:** 0
- **Status:** accepted

## Question

Which hardware produces the official numbers, and how fast is fast enough?

## Options

| Hardware | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Laptop only | Free | The load tool takes power from the server, so results are lower and vary more | Spread between repeated runs; whether the load tool is maxed out |
| Rented cloud machine | Money and setup time | Shared machines vary too; easy to forget to switch off | Same |
| Laptop, then cloud for final numbers | Money near the end | Two sets of numbers get mixed up | Same, per machine |

| Target for 99 of 100 admitted hold requests | Cost | Failure mode |
|---|---|---|
| 0.2 seconds | Most tuning, fewer people let in at once | May be out of reach on one laptop |
| 0.5 seconds | Moderate tuning | A short, noticeable wait |
| 1 second | Least tuning | Hides problems such as locks held too long |

For all three targets we would measure the slowest-1-in-100 time at rising loads.

## Decision

Laptop only, and 0.5 seconds. Benchmarks are repeated and the spread is reported.

## Akshay's reasoning

> we'll build for larger system but during developing we have less resources so i think 0.5 seconds is good

The README may claim only what was measured on this laptop.

## What would change my mind

The load tool is the bottleneck, or repeated runs differ too much to compare two versions.
