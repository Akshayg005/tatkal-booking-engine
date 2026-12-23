# Decision records

One file per decision, named `NNNN-short-title.md` and numbered from `0001`.
No code is written for a decision before its record exists.

## Template

```markdown
# NNNN: Title

- **Date:**
- **Gate:**
- **Status:** accepted, or superseded by NNNN

## Question

## Options

For each of the 2-3 options: cost, failure mode, and what we would measure.

## Decision

## Akshay's reasoning

## What would change my mind
```

## Index

- [0001: A payment that arrives after its hold expired is refunded](0001-late-payments-are-refunded.md)
- [0002: TypeScript](0002-typescript.md)
- [0003: Fastify](0003-fastify.md)
- [0004: Raw SQL with pg](0004-raw-sql-with-pg.md)
- [0005: Node's built-in test runner](0005-node-test-runner.md)
- [0006: Measure on one laptop, with a 0.5 second target](0006-laptop-and-half-second-target.md)
- [0007: Versions, linter and failure targets](0007-versions-linter-and-failure-targets.md)
