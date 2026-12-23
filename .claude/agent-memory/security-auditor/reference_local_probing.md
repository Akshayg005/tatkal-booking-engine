---
name: local-probing-pitfalls
description: Pitfalls when probing the local service - timeout probes need 75s+, other agents add noise to logs and 503s
metadata:
  type: reference
---

- Slow-connection probes need at least 75 s before you call a connection "still open": Node only checks timeouts every
  30 s by default. Test a suggested timeout fix on a throwaway in-process server; the obvious fix for SEC-001 failed.
- Other agents restart the database and kill connections while audits run. Before blaming a 503 or a database FATAL line
  on your own probe, compare its timestamp with your probe's.
- On 2026-12-23 the caller asked for small load tests only (a few hundred requests, under 20 s), so pool exhaustion
  through /health (SEC-003) was never pushed to failure. Ask for a quiet window or an isolated copy to finish that.
