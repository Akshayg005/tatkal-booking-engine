# 0001: A payment that arrives after its hold expired is refunded

- **Date:** 2026-12-23
- **Gate:** 0
- **Status:** accepted

## Question

A hold expires at 10:05:00. The provider's "payment successful" message arrives at 10:05:03. What does the system promise?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Always refund | Least code | The user loses the berth even if nobody else took it | Late payments, and whether each was refunded |
| Retry the berth, else refund | An extra path to build and test; I2 reworded | Adds a race between the late payment and the next buyer | Late payments rescued or refunded, and double sales |
| Pause expiry while paying | An extra "paying" state with its own time limit | Stuck payments lock berths in the rush, and a rule is still needed past the limit | Berth time lost to stuck payments |

## Decision

Always refund. This becomes invariant **I6** in [SPEC.md](../SPEC.md). I1 to I5 stay as drafted.

## Akshay's reasoning

> it's fair in a rush

Retrying the berth would also add one more race per late payment, at the busiest moment.

## What would change my mind

Many late payments are refunded while their berth was still free.
