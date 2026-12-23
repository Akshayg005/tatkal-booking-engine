# Map

Living map of the system: one component diagram, and one sequence diagram per flow.
Every box links to the code it stands for. Updated at the start of every gate.

**Gate 0: planned, not built yet.** The links to code are added as each part is built.

## Components

```mermaid
flowchart LR
  client[Client or CI] -->|GET /health| server[HTTP server<br/>Fastify, TypeScript]
  server -->|raw SQL through pg| db[(PostgreSQL 18<br/>in Docker)]
```

## Flows

### Health check

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  participant D as PostgreSQL
  C->>S: GET /health
  S->>D: a trivial query
  D-->>S: answer
  S-->>C: ok, only because the database answered
```
