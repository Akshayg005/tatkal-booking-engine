# 0004: Raw SQL with pg

- **Date:** 2026-12-23
- **Gate:** 0
- **Status:** accepted

## Question

How does our code talk to PostgreSQL?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Raw SQL (pg) | Every query written by hand | The typecheck sees a query as plain text, so a misspelled column shows up only when it runs | Query mistakes found by tests or later |
| Query builder (Kysely) | Another layer, still below version 1.0 | Its description of our tables drifts from the real ones | Same, plus how often we fall back to raw SQL |
| ORM (Prisma, Drizzle) | The biggest layer; both are mid-way through major version changes | Hides the exact queries and locks | Same, plus extra queries we did not expect |

## Decision

Raw SQL with `pg`. Every query is run by a test against a real PostgreSQL. Values always go in as query parameters,
never joined into the SQL text.

## Akshay's reasoning

> i think the locks should be seen

Raw SQL also adds the least work between our code and the database, which matters in the rush. Zero double sales (I1)
comes before speed.

## What would change my mind

Our own query code, not locks or indexes, limits speed or causes repeated mistakes.
