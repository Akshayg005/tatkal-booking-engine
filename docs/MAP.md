# Map

Living map of the system: one component diagram, and one sequence diagram per flow.
The table under the diagram links each box to its code. Updated at the start of every gate.

**Gate 1:** one user at a time can book a berth for part of a journey, read the booking and cancel it.

## Components

```mermaid
flowchart LR
  client[Client or CI] -->|book, read, cancel,<br/>health| server[HTTP server<br/>Fastify, TypeScript]
  server -->|raw SQL through pg,<br/>as a user with few rights| db[(PostgreSQL 18<br/>in Docker)]
  setup[Setup step<br/>before every server start] -->|tables and a demo train,<br/>as the owner| db
```

| Box | Code |
|---|---|
| HTTP server | [server.ts](../src/server.ts) starts and stops it, with settings from [config.ts](../src/config.ts); [app.ts](../src/app.ts) assembles it |
| What a request and an answer may contain | [route-rules.ts](../src/route-rules.ts) |
| Error answers | [errors.ts](../src/errors.ts) |
| What the log may contain | [logging.ts](../src/logging.ts) |
| Booking rules and their SQL | [bookings.ts](../src/bookings.ts); the addresses are in [routes/bookings.ts](../src/routes/bookings.ts) |
| Tables, and the rule that no berth is sold twice | [0001-trains-and-bookings.sql](../migrations/0001-trains-and-bookings.sql) |
| The rule that a cancelled booking stays cancelled | [0002-cancelled-stays-cancelled.sql](../migrations/0002-cancelled-stays-cancelled.sql) |
| Setup step | [setup.ts](../src/setup.ts), which uses [migrate.ts](../src/migrate.ts) to apply only the files that are new, and [demo-train.sql](../demo/demo-train.sql) |
| Connections to the database | [db.ts](../src/db.ts) |
| PostgreSQL, and how everything starts | [compose.yaml](../compose.yaml), [Dockerfile](../Dockerfile) |
| CI | [ci.yml](../.github/workflows/ci.yml) |

## Tables

```mermaid
erDiagram
  trains ||--|{ stops : "calls at"
  trains ||--o{ runs : "one per day"
  trains ||--|{ berths : has
  runs ||--o{ bookings : "is booked by"
  berths ||--o{ bookings : "is sold in"
```

A booking holds a run, a berth and a range of segments. Stops are numbered from 0, so a journey from stop 0 to stop 2 is
`[0,2)`. For one run and one berth, the ranges of active bookings can never overlap.

## Flows

### Book a berth

Code: [bookings.ts](../src/bookings.ts). Tests: [bookings.test.ts](../tests/bookings.test.ts),
[invariants.test.ts](../tests/invariants.test.ts) and [races.test.ts](../tests/adversarial/races.test.ts).

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  participant D as PostgreSQL
  C->>S: POST /bookings (train, date, class, from, to, name)
  Note over S: a field is wrong: 400 bad_request
  S->>D: find the run and the two stops
  D-->>S: run and stop numbers
  Note over S: no such run: 404 no_such_train<br/>wrong stations or direction: 400 no_such_journey
  S->>D: find the first free berth, and book it
  alt no berth is free for the whole journey
    D-->>S: no berth
    S-->>C: 409 sold_out
  else another buyer was faster
    D-->>S: a berth, but no booking (no_berth_sold_twice)
    S-->>C: 409 just_sold
  else
    D-->>S: the booking
    S-->>C: 201 with coach and berth
  end
```

Cancelling sets `cancelled_at`. The rule ignores cancelled bookings, so the berth is free at once. Cancelling again changes
nothing, and the database never lets a cancelled booking come back.

### Health check

Code: [health.ts](../src/routes/health.ts). Tests: [health.test.ts](../tests/health.test.ts).

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  participant D as PostgreSQL
  C->>S: GET /health
  S->>D: a trivial query
  alt the database answers
    D-->>S: answer
    S-->>C: 200 ok
  else it does not
    S-->>C: 503 unavailable, with no internal details
  end
```
