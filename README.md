# Tatkal booking engine

A backend for the Tatkal rush, when far more people than berths arrive at the same moment.
Built with Node.js, TypeScript and PostgreSQL.

**Status: Gate 0 of 7.** The server starts and reports whether it is healthy. It cannot book anything yet.
No performance has been measured yet.

## Start it

You need [Docker](https://docs.docker.com/get-started/get-docker/) 25 or later, with Compose. Ports 3000 and 5432 must be free.

```sh
docker compose up --build --wait --detach
```

This starts PostgreSQL, waits until it is ready, then starts the server. Check it:

```sh
curl http://127.0.0.1:3000/health
```

It answers `{"status":"ok","database":"up"}` only if the database has just answered a query.
Stop everything with `docker compose down`.

## Work on it

You also need Node.js 24.24 or a later 24.x version.

| Command | What it does |
|---|---|
| `npm ci` | Installs the exact pinned packages |
| `npm test` | Starts the database if needed, then runs the tests against it |
| `npm run lint` | Looks for common mistakes, such as a forgotten `await` |
| `npm run typecheck` | Checks the types |

## Find your way around

- [docs/MAP.md](docs/MAP.md): how the parts connect, with links to the code
- [docs/SPEC.md](docs/SPEC.md): what the system promises, and its target numbers
- [docs/decisions/](docs/decisions/README.md): why it is built this way
- [PLAN.md](PLAN.md): the gates, from this skeleton to the full system
