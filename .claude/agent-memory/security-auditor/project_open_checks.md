---
name: open-checks
description: What is still to check from the unfinished fifteenth audit (chaos run, 10b7232), and which fixes wait for a re-test
metadata:
  type: project
---

The fifteenth audit (2026-12-29, commit 10b7232, the chaos run) stopped after reading the code. Nothing was run. docs/SECURITY.md says what was read.

**Why:** the work was interrupted, and the next run should not start from zero.

**How to apply:** use a frozen copy of the commit, do these checks, then finish the paragraph "Fifteenth audit" in docs/SECURITY.md:
- chaos/run.ts line 249: `docker run` comes before the `try`. Suspected, not tried: if the port was taken in the meantime, the created container and its volume stay.
  Test it with the same command on a port that is in use. If the fix moves it into the `try`, the name (only the process id) could match a container kept with `--keep`, and `docker rm --force` would delete that one.
- Between `docker kill` and `docker start` the host port is free. Check that another PostgreSQL there refuses the password, and that a failed `docker start` still cleans up.
- What stays behind if run.ts itself is killed: servers and workers as well as the container?
- simulated/outside.ts: the pause and `log` with callers that hang up, and that the default behaves as before. The `bookingId` is not in the log lines.
- tests/chaos-check.test.ts and the change in tests/prepare-database.ts were not read.
- At most one `npm run chaos`, and only if nothing else heavy is running. Look at listening addresses and at the containers of the service before and after.
- Already known to the builder: the watcher hides query errors, kill() misses a child that ended by a signal, Ctrl+C leaves the container.

After that, re-test the fixes for SEC-035 to SEC-039 (SEC-035 first). Ways to test are in [[local-probing-pitfalls]]. Delete this file when all of it is done.
