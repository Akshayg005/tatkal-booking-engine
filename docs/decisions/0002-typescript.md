# 0002: TypeScript

- **Date:** 2026-12-23
- **Gate:** 0
- **Status:** accepted

## Question

Which language is the booking engine written in?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| TypeScript | Types to read and maintain; the lint plugin does not support TypeScript 7 yet | False confidence: types are not checked against real requests or rows at runtime | Mistakes caught by typecheck before a test ran |
| Plain JavaScript | Least to set up and read | Type mix-ups show up only if a test hits them | Type mix-ups that reached the tests or later |
| JavaScript with type comments | Wordier comments, checked by the same tool | An uncommented function goes unchecked unnoticed | Same as TypeScript, plus how much code is untyped |

## Decision

TypeScript, run directly by Node with no build step.

## Akshay's reasoning

> Finds our own mistakes

The typecheck reads our code before it runs, and never sees a live request. So every route also checks what it receives.

## What would change my mind

The typecheck rarely finds a mistake before the tests do.
