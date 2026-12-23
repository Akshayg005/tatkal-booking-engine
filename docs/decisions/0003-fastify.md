# 0003: Fastify

- **Date:** 2026-12-23
- **Gate:** 0
- **Status:** accepted

## Question

Which HTTP framework receives requests?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Fastify | One main package and its conventions | Shows internal error messages to users unless changed | Bad requests that reach the booking code; requests per second on the laptop |
| Express | Packages to choose and add for request checks and logs | A route added without its check | Same |
| Node's built-in server | We write routing, checks and logs | Bugs in our own plumbing | Same, plus how much plumbing we maintain |

Hono was left out: its current major version was about two weeks old.

## Decision

Fastify. A route can be added without its check here too, so the server refuses to start if any route does not declare
what it accepts and answers, or does not forbid the rest ([route-rules.ts](../../src/route-rules.ts)).

## Akshay's reasoning

Fewer parts to assemble, and less code of our own to test. It is also fast in its own benchmark, although we expect the
database to be the limit first.

## What would change my mind

Profiling shows Fastify, not the database, limiting the rush.
