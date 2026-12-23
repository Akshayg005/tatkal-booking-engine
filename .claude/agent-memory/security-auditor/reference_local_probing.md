---
name: local-probing-pitfalls
description: Pitfalls when probing the local service - timeouts, log rotation, load that exhausts the pool, testing the commit hook safely
metadata:
  type: reference
---

- Give slow-connection probes at least 75 s before calling a connection "still open". An idle kept-open connection is
  closed after about 73 s by design; that is not the SEC-001 problem.
- Test a suggested fix on a throwaway in-process server before writing it down. Obvious fixes have failed before.
- Logs rotate at 30 MB. Save `docker logs` to the scratchpad before any flood, and read the evidence before the next one.
- 300 connections do not exhaust the pool through /health (SEC-003); 3,000 for 6 s do. The container's own health check
  stayed healthy.
- Other agents may restart the database or cut connections during an audit. Compare timestamps before blaming your probe.
- Test check-commit.mjs with CLAUDE_PROJECT_DIR set to a scratch folder that has a ledger with an open High finding and no
  package.json: exit 2 means the command was recognised, and the test suite does not run.
- Some refusals happen inside Node before Fastify sees them (no Host, Expect, CONNECT), so check the logs, not just the status.
- Pipelined requests (100 per write, 20 connections) reach about 15,000 requests per second and wipe the 30 MB log in
  under 5 s; one request at a time per connection is far slower and understates a flood.
- For answer and log bypasses, build one throwaway app per case from src/app.ts: a schema that fails to compile stops the
  whole app. Use real PostgreSQL errors, because hand-made ones miss values that PostgreSQL puts in the message.
- Run the tests with `node --test` directly. `npm test` first runs docker compose, which may touch the containers.
