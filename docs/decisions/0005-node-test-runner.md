# 0005: Node's built-in test runner

- **Date:** 2026-12-23
- **Gate:** 0
- **Status:** accepted

## Question

Which tool runs the tests, including before every commit Claude makes?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Node's built-in runner | Fewer conveniences | Its coverage report is still experimental and may change | Time for the full run; tests that fail at random |
| Vitest | Two more packages (Vitest and Vite) | Vite processes our code first, so tests do not run it quite as the server does | Same |

## Decision

Node's built-in runner. It follows our rule of built-ins before packages, runs the code the way the server does, and no gate
needs Vitest's extras.

## Akshay's reasoning

Recommended by Claude and accepted by Akshay, along with its main downside: the coverage report may change.

## What would change my mind

We need a feature that is still experimental in Node's runner, or the tests become too slow to run before each commit.
