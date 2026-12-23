# Tatkal booking engine

A backend for the Tatkal rush, when far more people than berths arrive at the same moment.
Built with Node.js, TypeScript and PostgreSQL.

**Status: Gate 1 of 7.** One user at a time can book a berth for part of a journey, read the booking and cancel it.
Holds, payments, the waitlist and sign-in come later. No performance has been measured yet. When it is, all load will be
simulated, on one laptop that also runs the server and the database.

## Start it

You need [Docker](https://docs.docker.com/get-started/get-docker/) 25 or later, with Compose 2 or later. Ports 3000 and 5432
must be free.

```sh
git clone https://github.com/Akshayg005/tatkal-booking-engine.git
cd tatkal-booking-engine
docker compose up --build --wait --detach
```

This starts PostgreSQL, creates the tables and a demo train, then starts the server. Check it:

```sh
curl http://127.0.0.1:3000/health
```

It answers `{"status":"ok","database":"up"}` only if the database has just answered a query.

## Book a berth

Demo train 99001 runs from NDLS through CNB and PRYJ to DDU on 2030-01-01, with sleeper (`SL`) and AC 3-tier (`3A`) berths.

```sh
curl http://127.0.0.1:3000/bookings -H "content-type: application/json" \
  -d '{"train":"99001","date":"2030-01-01","class":"SL","from":"NDLS","to":"PRYJ","passengerName":"Asha"}'
```

The answer holds the coach, the berth and an `id`. Use the id to read or cancel the booking:

```sh
curl http://127.0.0.1:3000/bookings/<id>
curl -X POST http://127.0.0.1:3000/bookings/<id>/cancel
```

Book from PRYJ to DDU next, and you get the same berth again: the first passenger has got off by then.

Stop everything with `docker compose down`. Add `--volumes` to delete the bookings as well.

## Work on it

You also need [Node.js](https://nodejs.org/en/download) 24.24 or a later 24.x version.

| Command | What it does |
|---|---|
| `npm ci` | Installs the exact pinned packages |
| `npm test` | Starts the database if needed, then runs the tests in a separate database, `booking_test`. The database keeps running afterwards |
| `npm run lint` | Looks for common mistakes, such as a forgotten `await` |
| `npm run typecheck` | Checks the types |

## Find your way around

- [docs/MAP.md](docs/MAP.md): how the parts connect, with links to the code
- [docs/SPEC.md](docs/SPEC.md): what the system promises, and its target numbers
- [docs/decisions/](docs/decisions/README.md): why it is built this way
- [PLAN.md](PLAN.md): the gates, from this skeleton to the full system
