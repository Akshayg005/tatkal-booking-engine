# Versions

The pinned stack. Nothing is used unless it is listed here, and nothing is listed until
docs-scout has checked it against the official documentation.

| Name | Pinned version | Used for | Official docs | Date checked | Decision record |
|---|---|---|---|---|---|
| Node.js | 24.24.0 | Runtime, test runner | https://nodejs.org/docs/latest-v24.x/api/ | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md), [0005](decisions/0005-node-test-runner.md) |
| PostgreSQL | 18.7 | Database | https://www.postgresql.org/docs/18/ | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| btree_gist | 1.8, part of PostgreSQL 18.7 | Lets the rule for I1 compare numbers and ranges in one index | https://www.postgresql.org/docs/18/btree-gist.html | 2026-12-23 | [0009](decisions/0009-the-database-enforces-no-overlap.md) |
| Fastify | 5.12.10 | HTTP server | https://fastify.dev/docs/latest/ | 2026-12-23 | [0003](decisions/0003-fastify.md) |
| pg | 8.23.1 | PostgreSQL driver | https://node-postgres.com/ | 2026-12-23 | [0004](decisions/0004-raw-sql-with-pg.md) |
| @types/pg | 8.23.1 | Types for pg | https://www.npmjs.com/package/@types/pg | 2026-12-23 | [0004](decisions/0004-raw-sql-with-pg.md) |
| TypeScript | 6.0.3 | Typecheck | https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html | 2026-12-23 | [0002](decisions/0002-typescript.md), [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| ESLint | 10.17.0 | Lint | https://eslint.org/docs/latest/ | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| typescript-eslint | 8.77.0 | Lint rules for TypeScript | https://typescript-eslint.io/ | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| @eslint/js | 10.0.1 | ESLint's basic rules | https://eslint.org/docs/latest/use/configure/configuration-files | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| @types/node | 24.19.5 | Node's types, for the typecheck | https://www.npmjs.com/package/@types/node | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| fast-check | 5.0.1 | Random booking tests | https://fast-check.dev/docs/introduction/ | 2026-12-24 | [0012](decisions/0012-random-tests-with-fast-check.md) |
| node (Docker image) | 24.24.0-trixie-slim | Runs the server | https://hub.docker.com/_/node | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| postgres (Docker image) | 18.7-trixie | Runs the database | https://hub.docker.com/_/postgres | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| actions/checkout | v7 | CI: gets the code | https://github.com/actions/checkout | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| actions/setup-node | v7 | CI: installs Node.js | https://github.com/actions/setup-node | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| ubuntu-26.04 | runner label | CI: the machine it runs on | https://github.com/actions/runner-images | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| Docker Compose | Tested with 5.8.1 | Local start, settings from `.env` | https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/ | 2026-12-29 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
| Docker Engine | Tested with 29.10.2 | Local start; `start_interval` needs at least 25 | https://docs.docker.com/reference/dockerfile/ | 2026-12-23 | [0007](decisions/0007-versions-linter-and-failure-targets.md) |
