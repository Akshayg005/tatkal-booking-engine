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
- Do not run `npm test` while others work: it recreates the shared booking_test database. Use a database of your own.
- For races, create your own database as the owner, run migrations/0001 and demo/demo-train.sql by hand, and start buildApp on it.
  Do not call migrate(): it also changes booking_app, which belongs to the whole server and is shared with everyone.
- To test what a role may do to itself (password, settings), use a throwaway role, never booking_app.
- Bookings in the running service cannot be deleted by the server's user. Cancel the ones a probe makes.
- Read `docker logs` of the db container too: PostgreSQL logs whole failed statements and rows (SEC-019).
- Test races with 2, 20 and 200 callers and count status codes and the slowest answer. One at a time hides deadlocks.
- Best place for destructive tests: a PostgreSQL container of your own on another port, with the image and command from compose.yaml.
  There migrate(), booking_app and server-wide settings are safe to change. Remove it with `docker rm -f -v`, or its volume stays behind.
- To make every save hang: `ALTER SYSTEM SET synchronous_standby_names='nobody'`, then `SELECT pg_reload_conf()`.
- Above about 300 new connections at once, Windows refuses some (ECONNREFUSED). That is the laptop, not the service.
- To test setup.ts with a failing migration, copy src, migrations, demo and package.json to the scratchpad and link node_modules. Try a cast and a
  RAISE as well as a constraint: their values are in the message, not in `detail` (SEC-022). Remove the link with Node's rmdirSync, never `rm -r`.
- The database's port on this machine is DB_PORT in the ignored .env file (default 5432). Read it before connecting.
- To make a save slow in one database only: a constraint trigger, DEFERRABLE INITIALLY DEFERRED, that calls pg_sleep. statement_timeout does not
  cover it. Use this instead of synchronous_standby_names on a shared server. Try saves of 1.5 s as well as 4 s: they hit different limits.
- Never use the README's example keys to create a booking in the running service. Keys never expire, so the README's example would then answer
  "cancelled" for ever.
- Do not count log hits with Git Bash's `grep -ciFf`: it printed nothing at all. Use Node, and search for a control string that must be there.
- Commits can land during an audit. Compare HEAD and the times of the files in src before and after the tests, and say which commit the tests ran on.
- A refusal for a key that has a booking at the end is not a bug by itself: the other copy may have booked later. Record when each look began and
  when the twin was saved. Saves of 0.3 s with a few free berths cause many lost races; crowding alone rarely does.
- `now()` stays at the start of a transaction. Test every deadline rule with a transaction that was opened before the deadline and used after it.
- When another agent edits the working tree, audit a frozen copy of the commit, and load its src and migrations through one path setting.
- Measure memory with the server in a process of its own (`fork`), and compare a new route with an old one: the problem may be older than the change.
- The format `uuid` of ajv-formats also accepts `urn:uuid:` in front, which PostgreSQL refuses. Try it on every new id field.
- To test a lost database without stopping a container, put a small TCP proxy on 127.0.0.1 between the program and PostgreSQL, and cut that.
- On Windows, `child.kill('SIGTERM')` ends a Node program at once, so a clean stop of the worker can only be tested in a container.
- Test every rule that locks a row and then looks also in REPEATABLE READ and SERIALIZABLE: the database user may choose the mode, and the look may be old.
- Settings on PostgreSQL's command line (as in compose.yaml) win over ALTER SYSTEM. To try another value, set it on the role.
- `LIKE '%word%'` on pg_stat_activity finds the query itself. Leave out pg_backend_pid().
- To test signals to the worker, fork it inside a node container that shares the network of an own PostgreSQL container.
- A trigger that searches a list is harmless for one row and not for a batch: always measure the worker's full round (100 holds) with a long line too.
- To fill thousands of rows quickly, insert as the owner with `SET LOCAL session_replication_role=replica`, then ANALYZE. Measure as the real users.
- Check both orders of an upgrade: old server on new tables, and new server on old tables. Frozen copies of two commits are enough.
- For the whole Compose setup: `docker compose -p <own name>` with an override file that uses `ports: !override [...]` and another image name.
- expireHolds() picks the oldest overdue class of the whole database. Empty the tables before each measurement, or leftovers of an earlier script are measured.
  Sign of it: the time limit is hit while the database is idle.
- Measure promotions with many stops too: the number of short journeys per freed berth counts, not the length of the line.
- `createdb -T` does not copy the rights on the database, so temporary tables are allowed again in the copy. Do not report that.
- Never run the load and a stand-in server in the same process: the stand-in gets slow, and the program under test looks broken.
- Limits that refuse early need a test with few connections, not only with thousands: 60 were enough to shut everybody out. Run the same flood on the
  version before, to see whether a change made it worse.
- To test an own database that freezes: `docker pause` and `docker unpause` on the own container.
- The "NOT IN list" search in tryToBook() was fast on an uncounted table of 1.2 million rows and slow after ANALYZE. Test both, and at the 1 s limit with 8 connections. When comparing, change one thing at a time: in SEC-043 two things changed at once, so the cause stayed unknown.
- Before marking a finding fixed, repeat every row of its evidence, not only the row that the fix names (SEC-042).
- The load tool (bench/rush.ts) always names its image `tatkal-rush` and its containers `tatkal-rush-<pid>`. Check nobody else is mid-run before touching them, and never delete that image if it is not yours.
- The waiting room (src/waiting-room.ts) believes a ticket's number once its signature fits, and the number only ever rises and is saved. Test a huge signed number (the QUEUE_SECRET is public in compose.yaml) and a booking_app write of the max number: both wedge the room into "busy for ever", restart-proof, and only the owner can reopen it by raising door. A hard cap at reserved breaks the Gate 5 cross-server test; cap the jump a bounded amount above reserved instead.
- To drive the room in-process with a clock you control, construct WaitingRoom({perSecond, secret, isBusy, now, load, save}) with your own now()/store; its own tests/waiting-room.test.ts show the pattern. QUEUE_SECRET must be >=16 chars and != PAYMENT_SECRET, else the server will not start.
- SEC-043's slow plan (counted table): proved it needs BOTH many dead/cancelled rows on the hot run AND other runs full; remove the other trains and the old NOT-IN search drops from ~110 ms back to ~18 ms. Always keep the pre-fix code as a control on the identical rows (import the old commit's bookings.ts) so a fix is not credited to a changed dataset.
- To isolate a planner regression, test four states on the same rows: not counted, counted, index added to an already-counted table and not analyzed since (what a migration does), and counted after analyze. Run each at the 1 s sales limit on 8 connections, not just one query.
- ImpatientPool (src/db.ts): to prove no double-hand-out, 60 workers mixing pool.query and connect/release, mark each client with the worker id in a Map and check it is unchanged after the await; also watch pool.waiting for negatives and totalCount for leaks after the flood settles.
- To test connection loss without touching another agent's containers: a tiny net proxy on a spare port in front of your own PostgreSQL, with a settable open-delay and a "dead" switch that destroys sockets. docker restart/stop/start on your OWN container is fine too.
- Light logic-only audit without a database or container: `git show <commit>:src/<file>.ts` the changed files into a scratch dir, junction-link a frozen copy's node_modules (remove it with fs.rmdirSync, never rm -r), and drive WaitingRoom/SoldOut with a fake now() and injected load/save/search. This exercises ticket, leave, renew, empty-number and sold-out logic with no DB. Good when the laptop is busy (check >=2 GB free first).
- WaitingRoom.renew idle-bump (969284f): door and last climb exactly 1/s while someone renews and nobody waits, driven by a single boolean, so it is global (not per client) and cannot be amplified; the ticket still dies at OLDEST_TICKET (1 h) because renew keeps the original t=seconds. With a queue behind, an aged-out renewer drops to the back; only in an empty line do they walk straight in.
- EmptyNumbers (969284f) is one bit per number in 1024-number blocks, trimmed by forget(doorOneTurnAgo) as the door advances. It only grows while the door is stopped (sales busy or DB away); 300,000 marks cost ~40 MB rss in a bare node process (mostly the runtime, not the bits). Not trimmed while stopped - a load check for a sustained stopped-door attack is still open.
- answerFromMemory runs BEFORE the waiting-room door, so "sold out" (409) is returned without a ticket; it looks up the asker's OWN idempotency-key on the `memory` pool and answers `busy` if the look fails, never "sold out". learn() only fires on a real through-the-door sold_out, so free berths cannot be poisoned to read as sold out.
- Measure findSoldOut() with every part of the journey sold by itself and with 60 stops, not only with whole journeys sold: 82 ms became more than 1 s (SEC-050).
- To see what each route does at its time limit: `LOCK TABLE bookings IN ACCESS EXCLUSIVE MODE` in an open transaction of an own database. Look at the log level too, not only at the answer (SEC-051).
- For the door (SEC-049), measure how long newcomers wait with one key and with many keys. Without a line in front of it, a slow door hides behind a low number of newcomers.
- Before a probe uses a booking, check that the booking really has an id: with the waiting room the answer may be 202 `queued`. Use the ticket first, or reading, cancelling and lock tests only return 400 and prove nothing.
- Filling a table with rows that are born cancelled is not the same as holding and then cancelling them: the second leaves dead row versions, so the table is larger and PostgreSQL may choose another plan. Save the plan and the prices (EXPLAIN), not only the times, or nobody can explain later why a result does not come back (SEC-043).
- The plan of Gate 5 was reviewed before it was built: 22 numbered points at the end of docs/SECURITY.md. Test them when the parts are built.
