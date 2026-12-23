# Map

Living map of the system: one component diagram, and one sequence diagram per flow.
The table under the diagram links each box to its code. Updated at the start of every gate.

**Gate 0:** a server that can answer whether it is healthy. It cannot book anything yet.

## Components

```mermaid
flowchart LR
  client[Client or CI] -->|GET /health| server[HTTP server<br/>Fastify, TypeScript]
  server -->|raw SQL through pg| db[(PostgreSQL 18<br/>in Docker)]
```

| Box | Code |
|---|---|
| HTTP server | [server.ts](../src/server.ts) starts and stops it, with settings from [config.ts](../src/config.ts); [app.ts](../src/app.ts) assembles it |
| What a request and an answer may contain | [route-rules.ts](../src/route-rules.ts) |
| Error answers | [errors.ts](../src/errors.ts) |
| What the log may contain | [logging.ts](../src/logging.ts) |
| Raw SQL through pg | [db.ts](../src/db.ts) |
| PostgreSQL, and how everything starts | [compose.yaml](../compose.yaml), [Dockerfile](../Dockerfile) |
| CI | [ci.yml](../.github/workflows/ci.yml) |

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
