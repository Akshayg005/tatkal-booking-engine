# Map

Living map of the system: one component diagram, and one sequence diagram per flow.
Every box links to the code it stands for. Updated at the start of every gate.

**Gate 0:** a server that can answer whether it is healthy. It cannot book anything yet.

## Components

```mermaid
flowchart LR
  client[Client or CI] -->|GET /health| server[HTTP server<br/>Fastify, TypeScript]
  server -->|raw SQL through pg| db[(PostgreSQL 18<br/>in Docker)]
```

| Box | Code |
|---|---|
| HTTP server | [server.ts](../src/server.ts) starts and stops it; [app.ts](../src/app.ts) checks requests and handles errors |
| Raw SQL through pg | [db.ts](../src/db.ts) |
| PostgreSQL | [compose.yaml](../compose.yaml) |

## Flows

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
