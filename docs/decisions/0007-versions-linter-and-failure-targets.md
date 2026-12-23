# 0007: Versions, linter and failure targets

- **Date:** 2026-12-23
- **Gate:** 0
- **Status:** accepted

## Question

Which versions and linter do we pin, and what are the starting targets for the Gate 5 kill test?

## Options

| Item | Picked | Main alternative | Why not the alternative |
|---|---|---|---|
| Node.js | 24.24.0, a Maintenance LTS supported until April 2028 | 26.15.1, the Active LTS | Another project on the same laptop is set to Node 24, and the laptop has one shared Node version |
| PostgreSQL | 18.7 | 19.0 | Five weeks old, with no fix release yet |
| Linter | ESLint 10 with typescript-eslint, on TypeScript 6.0.3 | Biome, on TypeScript 7 | Its rule for a forgotten `await` is still experimental |
| CI | GitHub Actions on ubuntu-26.04, with GitHub's own checkout and setup-node actions, v7 | Other CI services | The code will be on GitHub, so nothing else needs an account or a secret |
| Lint and type helpers | @eslint/js, @types/node | Leaving them out | ESLint's basic rules are a separate package, and TypeScript needs Node's types to check our code |
| Gate 5 targets | Under 1% failed requests, recovery within 10 seconds | Setting them at Gate 5 | PLAN.md asks for target numbers at Gate 0 |

- **Cost:** TypeScript 6 and Node 24 are each one major version behind.
- **Failure mode:** the pinned versions age, and security fixes are missed.
- **What we would measure:** the failure targets are a proposed starting point. Nothing has been measured yet.

## Decision

As picked above. Node 24.24.0 has the current security fixes and marks running TypeScript directly as stable.
Docker images are pinned by digest and CI actions by commit, so what runs is exactly what was tested.

## Akshay's reasoning

Recommended by Claude and approved by Akshay, who asked for the effect on other projects to be checked before Node was upgraded.

## What would change my mind

typescript-eslint supports TypeScript 7; the other project moves to a newer Node; or a Gate 5 measurement shows a target is
trivial or out of reach.
