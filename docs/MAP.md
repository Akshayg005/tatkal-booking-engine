# Map

Living map of the system: one component diagram, and one sequence diagram per flow.
The table under the diagram links each box to its code. Updated at the start of every gate.

**Gate 1:** one user at a time can book a berth for part of a journey, read the booking and cancel it.

## Components

```mermaid
flowchart LR
  client[Client or CI] -->|book, read, cancel,<br/>health| server[HTTP server<br/>Fastify, TypeScript]
  server -->|raw SQL through pg,<br/>as a user with few rights| db[(PostgreSQL 18<br/>in Docker)]
  setup[Setup step<br/>runs once, before the server] -->|tables and a demo train,<br/>as the owner| db
```

| Box | Code |
|---|---|
| HTTP server | [server.ts](../src/server.ts) starts and stops it, with settings from [config.ts](../src/config.ts); [app.ts](../src/app.ts) assembles it |
| What a request and an answer may contain | [route-rules.ts](../src/route-rules.ts) |
| Error answers | [errors.ts](../src/errors.ts) |
| What the log may contain | [logging.ts](../src/logging.ts) |
| Booking rules and their SQL | [bookings.ts](../src/bookings.ts); the addresses are in [routes/bookings.ts](../src/routes/bookings.ts) |
| Tables, and the rule that no berth is sold twice | [0001-trains-and-bookings.sql](../migrations/0001-trains-and-bookings.sql) |
| Setup step | [setup.ts](../src/setup.ts), which uses [migrate.ts](../src/migrate.ts) |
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

Code: [bookings.ts](../src/bookings.ts). Tests: [bookings.test.ts](../tests/bookings.test.ts) and
[invariants.test.ts](../tests/invariants.test.ts).

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  participant D as PostgreSQL
  C->>S: POST /bookings (train, date, class, from, to, name)
  S->>S: check every field
  S->>D: find the run and the two stops
  D-->>S: run and stop numbers
  S->>D: insert a booking for the first free berth
  alt no berth is free for the whole journey
    D-->>S: no row
    S-->>C: 409 sold_out
  else someone else has just sold this berth
    D-->>S: refused by no_berth_sold_twice
    S-->>C: 409 just_sold
  else
    D-->>S: the booking
    S-->>C: 201 with coach and berth
  end
```

Cancelling sets `cancelled_at`. The rule ignores cancelled bookings, so the berth is free at once.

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
