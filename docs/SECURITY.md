# Security findings

Kept by the security-auditor subagent. An open Critical or High finding blocks the commit and the gate.
A finding is marked fixed only after it has been re-tested.

- **Severity:** Critical, High, Medium, Low
- **Status:** open, fixed, accepted

## Findings

First audit: 2026-12-23, end of the Gate 0 build. Severity is for the skeleton as it runs today, reachable only
from this laptop. Where a finding gets worse once the service is on the internet, the severity line says so.

Second audit: 2026-12-23, after the fixes for the first one. It re-tested SEC-001 to SEC-008 and added SEC-009 to SEC-013.
Third audit: 2026-12-23, on commit `9e3da0a`. It re-tested SEC-005 and SEC-009 to SEC-012, and added SEC-014 and SEC-015.
Fourth audit: 2026-12-23, on commit `de5f145`, the first bookings of Gate 1. It re-tested SEC-002, SEC-008, SEC-012, SEC-013 and
SEC-014, and added SEC-016 to SEC-021. SQL built from input, slow regular expressions, and values in error answers were
checked as well, without a finding.
Fifth audit: 2026-12-24, on commit `10b7a98`. It re-tested SEC-013, SEC-014, SEC-016, SEC-017 (the log part), SEC-019 and SEC-021, and
added SEC-022 and SEC-023. Races and failures ran in a throwaway PostgreSQL with the same image and settings.
Sixth audit: 2026-12-24, on commit `ef184e3`. It re-tested SEC-014, SEC-022 and SEC-023 in a throwaway PostgreSQL, and checked the new `RESET`
after each migration file, without a new finding.
Seventh audit: 2026-12-27, on commit `0dc0aff`. It re-tested SEC-022, and checked the new development dependency fast-check 5.0.1 and the pure-rand
8.4.2 it brings, without a finding. Both checksums in `package-lock.json` match the npm registry, no package in the file has an install script, and
`npm audit` knew no vulnerability in any of the 160 packages on that day. The running image contains neither of the two.
Eighth audit: 2026-12-29, on commit `58e12e8`, the races and repeated requests of Gate 2. It re-tested SEC-013, added SEC-024 and SEC-025, and
notes at SEC-003, SEC-015, SEC-017, SEC-018 and SEC-020 say what Gate 2 changes there. SEC-005, SEC-008 and SEC-009 do not change. Migration 0003, the new
`DB_PORT` setting and the benchmark were checked without a finding of their own.
Ninth audit: 2026-12-29, on commit `33c7870`, the fixes for repeated requests. It re-tested SEC-013, SEC-024 and SEC-025, and checked the hidden headers,
the README and the new benchmark step in CI, without a new finding.
Tenth audit: 2026-12-29, on commit `63796b2`, step 1 of Gate 3: holds with a price and a deadline. It added SEC-026, and a note at SEC-018. As `booking_app`,
no step could be skipped, no ended booking came back, and no saved price or deadline could be changed. Old bookings kept all their data. `HOLD_SECONDS` and the new
fields in the answers were checked without a finding. While migration 0004 is new and the old server still runs, its bookings and cancellations fail, and sell nothing.
Eleventh audit: 2026-12-29, on commit `f1fc2b8`, step 2 of Gate 3: signed payment messages and refunds. It re-tested SEC-026, rated SEC-013 again, added SEC-027 and
SEC-028, and notes at SEC-003, SEC-017 and SEC-020. Without the secret, no message was accepted or read as JSON: 401 for every missing, doubled, changed, old or future signature, 415
for other kinds of content, and 413 above 1 MB. The secret, signatures and booking ids were not in the log. After 80 rounds in which a cancellation and a payment
met, and every other test over HTTP, each payment that was stored had been used or marked for a refund, and none was used twice.
Twelfth audit: 2026-12-29, on commit `81bf83a`, step 3 of Gate 3: the worker. It added SEC-029 to SEC-032, and notes at SEC-018 and SEC-026. Checked without a finding:
the worker follows no redirect, gives up on silent answers and endless headers after 5 s, and does not read endless answers. Its log held no names, booking ids or database password in these tests. When its
database connection was cut for 7 s, it went on by itself, and within 4 s of the return an overdue hold had ended and a refund had been sent.
Thirteenth audit: 2026-12-29, on commits `fff3bd2` and `ce98ab6`, in a PostgreSQL container of its own. It re-tested SEC-027 to SEC-032, added SEC-033 and SEC-034, and a note at
SEC-019 and SEC-020. The rights in the database after `setup.ts` were listed for both users and for everybody: neither user can create anything, delete a row, disable a trigger or change the
other one's password, and `lock_payment` is the only function of ours that runs as the owner. A changed `search_path` does not fool it, and only `booking_app` may call it.
Somebody who keeps every payment locked with it stops cancellations of paid bookings, but new payments go through, and the same user could stop more than that with a plain
`UPDATE bookings SET status = status`. In a Linux container the worker finished its 4 running jobs after SIGTERM and stopped after 2 s, with exit code 0.
Fourteenth audit: 2026-12-29, on commits `3ccd968`, `ac6cfb2` and `74fb762` (step 4 of Gate 3) and `79673da` (the waitlist), in containers of its own. It re-tested SEC-029, SEC-033 and
SEC-034, added SEC-035 to SEC-039, and notes at SEC-017, SEC-018 and SEC-020. Checked without a finding:
- A paid booking that is cancelled gets exactly one refund and one message: in 60 rounds with six cancellations at once, with ten copies of the payment message, and through the whole flow from hold to refund.
- Neither database user could change a place in line, take a berth out of turn, or replace a function. Paying while waiting leads to a refund. The answer to somebody who waits holds no name and no place in line.
  `booking_app` can write a `berth_offered` message for any booking, as it already could with the other kinds.
- The upgrade from 0009 to 0010 changed no row besides the new class. The old server kept working on the new tables, but answered 404 for somebody who waits.
- The server, the worker and the simulated outside run as `node` without any capability, on a read-only file system. The worker's `/tmp` takes 1 MB and starts no programs. CI has no secrets and may only read the code, and
  `tests/smoke.ts` talks to 127.0.0.1 only. `ANALYZE` in the setup caused nothing to report.
Fifteenth audit: 2026-12-29, on commits `10b7232` (the chaos run) and `5e5d14e` (the fixes for SEC-035 to SEC-039), in a PostgreSQL container of its own. It re-tested SEC-035 to SEC-039 and added SEC-040 and SEC-041. The chaos run
has no finding:
- In one run of 60 s, its programs listened on and talked to 127.0.0.1 only, and never to the ports of the running service. Its database password differs from the one in `compose.yaml`, and its programs get nothing from this machine but `PATH` and `SystemRoot`.
  The run ended without problems, and the service's containers did not restart.
- With the port of its database taken just before the start, it stopped with an error and left no container and no volume. If the container's name is taken, the other container stays. On Windows, a server ends when the program that started it is killed.
- `.dockerignore` keeps `chaos/` out of the image, and `simulated/start.ts` does not use the options that were added for the chaos run.
Sixteenth audit: 2026-12-30, on commits `a08522f` (connections for each kind of work) and `44e83e7` (ending holds of many trains together), in a PostgreSQL container of its own. It re-tested SEC-003, SEC-040 and SEC-041, and added SEC-042.
Checked without a finding:
- A payment message without a valid signature never needs a database connection: 16,411 of them in 10 s left the 40 real ones untouched, at 21 ms or less.
- A sale that waits for a stuck one gives up after 0.2 s and takes another berth. All 9 connections were kept, and none had an open transaction or a lock, also when every free berth was stuck. Nothing was sold twice. A repeat with the key
  of the stuck sale got `just_sold`, and its own booking once that was saved.
- Migration 0012 removed 20,000 invented lines, and `take_turn()` now refuses every class but the four.
- "busy" tells a client only that many requests are waiting. Nothing has been saved then, and repeating with the same key is safe.
Seventeenth audit: 2026-12-30, on commits `50bcaec` to `33405fd` (Gate 4: joining gets its own pool, the search and the waitlist use one list, the load tool), in a PostgreSQL container of its own. It re-tested SEC-042 (partly fixed) and added SEC-043 to SEC-045. Its first version called SEC-042 fixed, left out SEC-044 and SEC-045, and named a cause for SEC-043 that was not isolated. All three are corrected here.
Checked without a finding:
- Migration 0014 keeps every function's owner, `search_path`, volatility, rights and `SECURITY DEFINER` exactly as before (`check_booking_step()` is an invoker function owned by `booking`; `give_to_the_line()`, `take_turn()` and `lock_payment()` are definer). The triggers are unchanged.
- Neither user can make somebody wait while a berth is free, or join when a berth is free: through a NULL stop, run or class, a wrong class, `from = to`, a foreign run or train number, or 31 settings that a role may set for itself (`work_mem`, `enable_hashagg`, `jit`, `transform_null_equals`, `plan_cache_mode` and the rest), with the train free and full, one by one and all together. `booking_app` can `ALTER ROLE` only itself, but what it sets stays (SEC-044). In `repeatable read`, joining and every change of status are refused, and an ordinary booking still works.
- The load tool writes nothing personal or secret into a tracked file: profiles go to a mounted folder, plans and numbers to files the user names on the command line, and `pg_stat_statements` keeps 70 characters of each statement without its values. It builds its own containers, network and random passwords, and never reaches the running service or its database.
Eighteenth audit: 2026-12-30, on commit `7189f7f` (Gate 4: the waiting room, which lets people in by number when a crowd asks for a berth), in a PostgreSQL container of its own, with the real server from a frozen copy. It added SEC-046 to SEC-049. SEC-048 and SEC-049 were measured in that audit but left out of its report, and were added on 2026-12-31.
Checked without a finding:
- Tickets cannot be forged, changed, shared between keys, replayed after the turn is over, or kept past the hour. 18 kinds of odd ticket (another key, a smaller or zero number, a 16-digit number, the payment or job purpose, the payment secret, 61 minutes old or ahead, capital hex, leading zero, spaces, a tab, Arabic or Latin-1 digits, two tickets joined by a comma, 20 KB, a zero byte) each counted as none and sent the asker to the back of the line, never an error and never a better place. The key is lower-cased, so the same key in capitals keeps its place. The header sent twice is joined by Node and never matches. The signature is compared with `timingSafeEqual` over a fixed 64 hex characters.
- A ticket whose turn has come is good for a repeat (201 five times), but is still only a key for the booking it already made: used for another class it gets `key_reused` (422), and for another train it reads that train and gets 404, never a second booking.
- The purposes `payment`, `job` and `queue` are separated in the signed bytes, so a ticket is no payment signature and the other way round (a payment message signed for the queue got 401).
- `booking_app` has only `SELECT`/`UPDATE` on the three number columns of `waiting_room`: it cannot delete the row, insert, truncate, lower the numbers (the trigger refuses), disable the trigger, drop the function, or set `session_replication_role`. `booking_worker` cannot even read the table.
- The room remembers no people: 300 connections joining for 10 seconds (about 48,000 numbers given out) left every newcomer, read and `/health` answered, the slowest 884 ms, and memory at 183 MB. So it does not make SEC-018 worse for memory. "Answered" means `queued` for the newcomers: what such a flood does to their wait is SEC-048.

Nineteenth audit: 2026-12-30, on commit `9b7f190` (Gate 4: the fixes for SEC-043 to SEC-046, and the simulated crowd now goes through the room), in a PostgreSQL container of its own, with the real server from a frozen copy. It re-tested SEC-042 to SEC-046 and accepted SEC-047.

Twentieth audit: 2026-12-31, on commits `cbbf7dd` ("sold out" answered from memory before the door, empty numbers skipped) and `969284f` (a renewed turn is kept while nobody new comes, and after a crash), read against `4c650d9`. Light work only, because the laptop was in use: the changed files were read from the commits and the logic was exercised in one in-process run with a clock of its own and no database (`src/sold-out.ts`, `src/waiting-room.ts`). No new finding; load-dependent checks are listed at the end for when the laptop is free.
Checked without a finding:
- `src/sold-out.ts` and `answerFromMemory`: a journey is remembered as sold out only after a real search through the door found nothing, so a free berth cannot be made to read as sold out; a wrong "sold out" lasts at most two seconds, is refreshed once a second, and is corrected the moment a berth frees (shown with an injected search). The memory is capped at 200 journeys, a journey still being asked about is not evicted by a flood of others, one nobody asks about for 30 seconds is dropped, and only real trains and stations get in. Nobody with a saved booking hears "sold out": the key is looked up first, on its own pool, and a failed look answers `busy`, never "sold out". One exception for a booking still being made was found the same day by attacking the code: while one copy of a request waits at the door for the numbers to be saved, a second copy can hear "sold out", and the first can still get a berth. There is one booking, and asking again finds it. Changed in `7386a53`: the server now knows the key of every request from its arrival to its answer. Read in the twenty-first audit, not tried. The look uses the asker's own idempotency-key, so it reveals nothing about another person's booking beyond what the key, a 122-bit secret, already lets its holder learn (SEC-025).
- `leave()` and the empty numbers: a number can be freed only by a valid ticket for the same key, so nobody can empty another person's place, before or after a restart (the skip-range and forged numbers are refused). Skipping empty numbers moves the door past them for free but never admits more real people than `QUEUE_PER_SECOND` (12 real turns in a second at a rate of 10, with 59 empties in front). The store of empty marks is one bit per number and is trimmed as the door passes; even 300,000 numbers left empty with the door held stopped cost about 40 MB of process memory and were walked past within seconds once the door opened.
- `renew()`: no way to misuse it was found. It does not keep every turn it should, though: the attack of the same day showed turns lost when the last person in line leaves, or with pauses of 31 to 58 seconds. That costs a place in line, no booking. Changed in `7386a53`: a renewed turn no longer has a number, and counts open seconds. Read in the twenty-first audit, not tried. The rest of this point describes the version before. The ticket still dies at one hour, because the original time is kept through every renewal. Past the hour a holder with a queue behind them goes to the back (number 1 became 502 behind 500 waiters); only in an empty line do they walk straight back in, as anyone would. While a client renews every second and nobody waits, the door and the last number climb by exactly one a second, and globally rather than per client (one flag), so the bigint counters and the saves grow negligibly and cannot be sped up.
- The new `memory` pool adds 3 connections; the server now opens 22 in all (sales 8, joining 2, buyers 4, payments 3, health 1, memory 3, queue 1), well under PostgreSQL's default `max_connections` of 100 on one laptop. It is an `ImpatientPool` like the rest and does not change SEC-045.
Only read, not run under load (deferred until the laptop is free): the `memory` pool's key-looks under a real sold-out rush (3 connections, which may shed to `busy`), the once-a-second search cost with 200 live journeys, 22 connections per server against `max_connections` once several servers run (Gate 5), and the empty-marks store under a sustained real attack with the door stopped.

Twenty-first audit: 2026-12-31, on commits `7386a53` (a renewed turn counts open seconds, migration 0017, every copy of a request is known from its arrival) and `74f290c` (one question for many keys), against `dbac2c0`. The code was read, not attacked: a safety check stopped the first probes, and they were not tried again. So nothing below rules anything out, except where it says "measured". Two database costs were measured in a PostgreSQL container of its own, which led to SEC-050.
What reading showed:
- A renewed turn is signed for a purpose of its own (`turn`), and the letter `r` in front decides which purpose is checked. So by reading, it cannot pass for a number in line, a payment message or a job, nor the other way round. An open second that lies ahead of the server's count is accepted. The server only signs such a ticket itself, so this matters after a crash (0022) or after an older backup was put back. The one-hour limit still holds then.
- `QUEUE_PER_SECOND` limits how many turns begin, not how many are open. Whoever keeps hearing `busy` can keep many turns open for up to an hour. What then protects the database is the limit of 50 waiting sales, not the door (SEC-049).
- Migration 0017 gives `booking_app` only `SELECT` and `UPDATE` on the new column, and the trigger refuses to lower it. As with the other numbers, `booking_app` could write the highest value. After a restart, the next second would break the `CHECK`, saving would fail and the door would stop. The owner's steps in 0022 set this column back as well.
- `lookForKeys`: the route has checked that every key is a UUID, so by reading no single key can make the shared question fail. The list has no limit of its own: it is as long as the number of requests that arrive during one question. Measured on a table of 25,920 bookings: 1,000 keys take 6 ms, 5,000 take 18 ms and 20,000 take 58 ms, so a long list alone does not reach the limit of one second. If a question is slow, everybody who waits for the next one hears `busy` after half a second, never "sold out".
- `Working` forgets a key when its last request has its answer, so it is as large as the number of requests in progress. Somebody who sends the same key as another person at the same moment can hear `queued` instead of "sold out", and so learns that the other request exists. They need the key for that (SEC-025).
- The checks that moved into the handler still run after validation, in the same order, with the same limit of 50 waiting sales.
- Not measured: the looks for keys in a real rush on a sold-out train, and the marks for empty numbers while the door is stopped for long.

Twenty-second audit: 2026-12-31, on commits `6753d21` to `793847b` (one pass for all sold-out journeys of a run, `busy` for a statement over its limit, one booking for all copies of a request, a slow door instead of a shut one), against `03bbe40`, with a server and a PostgreSQL container of its own. It re-tested SEC-049 (fixed for one key) and SEC-050 (fixed),
read SEC-048 again, and added SEC-051.
- **Copies with the same key, tried:** 40 times, two equal requests and one with another passenger's name were sent at the same moment. The one with the other name never got an id: it heard `key_reused` 38 times and `queued` twice. By reading, sharing an answer shows nothing that asking a moment later would not: whoever has the key and all details, the name included, gets the
  booking, as before (SEC-025).
- **Can a shared try be kept hanging?** With the whole table locked, 8 copies that shared one try waited 1.2 s. By reading, they use one connection together, the limits in `book()` end every try in under 5 s, and a client has no way to make one slower for others, because only its own key shares it. The number of waiting copies has no limit of its own: they no longer count among the 50 waiting sales.
  Comparing is cheap: 20,000 copies took 22 ms.
- **A small gap, no finding:** those 8 copies heard 500 instead of `busy` or `just_sold`. `hasBooking()` at the end of `book()` runs with the limit of 200 ms for locks, and nobody catches that error (55P03). It needs a lock on the whole table, such as a migration takes. Nothing was saved, and a repeat is safe.
- **`busy` at the time limit (57014), tried:** with the table locked, a payment, a read and a cancellation heard 503 after 2.0 s, and `/health` stayed ok. The same payment, sent again afterwards, was used and confirmed its booking. Whoever repeats costs one connection for at most 2 s each time, as with the 500 before. What it hides is SEC-051.

Twenty-third audit: 2026-12-31, on `b90f598` to `db4b8e4` (a warning for statements over their limit, `busy` for a lock that takes too long, a random and growing pause in line, longer turns, the load tool), a short one: mostly reading, and one small run with a server and a PostgreSQL container of its own. It re-tested SEC-051 (fixed), read SEC-048 and SEC-049 again, and found nothing new.
- **55P03 as `busy`, read, not tried:** only the connections for sales have a limit for locks, so only bookings can hear it. It hides nothing, because it is a warning in the log with its code. Repeats cost one connection for at most 0.2 s each, and the ticket is renewed as with every `busy`. The run was meant to try this as well, and reading and cancelling a booking too, but its test request was still in line and did not get that far.
- **The random pause, read, not tried:** it comes from `Math.random()`, which is not meant for secrets, and is used for nothing else in `src/`. It tells no more than `ahead` does, which is public on purpose (SEC-047).
- **The load tool and the chaos check, read, not tried:** everything they start, read or remove carries the name `tatkal-rush-<process id>`, and their database has a port of its own on 127.0.0.1. The change in the chaos check is one question to its own database. Two things reach further, and only by reading: `docker stats` lists all containers, of which the tool keeps its own, and `docker ps` puts the names of the other running
  containers, and the processor model, into the `--json` file. That is older than these commits. Look at the file before publishing it.

Twenty-fourth audit: 2027-01-02, on `21086df` to `34e241e` (a door of 80 a second, the benchmark of the search, the documents of Gate 4), by reading, with one harmless request to the running server. No new finding in what is built. It corrected SEC-043, and added notes at SEC-015, SEC-048 and SEC-049.
- **`bench/search.ts`, read, not run:** it starts one container with a name and passwords of its own and a random port on 127.0.0.1, fills it with invented data, and removes it with its volume at the end. It reaches nothing else. After Ctrl+C the container stays, and the first line that it prints says how to remove it.
- **The documents** hold no secrets, and no names of the computer or of its folders.
- **The records 0025 to 0028** are only a plan. What is missing in them is at the end of this file, [the plan of Gate 5](#the-plan-of-gate-5-read-before-it-is-built).

For fixed findings, the location and evidence describe the code as it was before the fix.

### SEC-001: a slow client can hold a connection for 60 seconds, not 10

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/app.ts` line 13
- **Evidence:** `requestTimeout: 10_000` is set, but it is not what happens. Against `127.0.0.1:3000`, a request that sent
  one byte of its body every 2 seconds got `408 Request Timeout` after 60.7 s. Unfinished headers, and a connection that
  sent nothing, were closed after 31.3 s. Two Node defaults are involved: timeouts are only checked every 30 s, and
  `headersTimeout` is 60 s. The 60 s body limit fits Node swapping the two limits when `headersTimeout` is the larger one
  (inferred from the tests, not read in Node's source).
- **Attack:** An attacker opens thousands of connections and sends one byte now and then on each. Each one costs the
  attacker almost nothing and stays open six times longer than the code says, until the server has no connections left.
- **Suggested fix:** Pass `http: { headersTimeout: 5_000, connectionsCheckingInterval: 1_000 }` to `fastify()` as well.
  Tested on a throwaway server with the installed Fastify: slow body closed after 10.1 s, slow headers and silent
  connection after 5.1 s. Neither setting is enough alone (body: 30.0 s and 60.7 s). Add a test for it.
- **Re-tested:** 2026-12-23, fixed. Against the running service, a slow body was closed with `408` after 10.9 s (also when
  sent in chunks), and slow headers and a silent connection after 5.9 s. `tests/limits.test.ts` covers headers and body.

### SEC-002: the server logs in to the database as a superuser

- **Severity:** Low (High once deployed)
- **Status:** fixed
- **Location:** `compose.yaml` lines 5 and 22
- **Evidence:** `select rolsuper from pg_roles where rolname = current_user` as the app's user `booking` returns `t`.
  The PostgreSQL image makes `POSTGRES_USER` a superuser, and `DATABASE_URL` uses that same user.
- **Attack:** If a later gate has one SQL injection bug, the attacker does not just read bookings. As a superuser they can
  drop every table, turn off protections such as row-level security, and run programs inside the database container.
- **Suggested fix:** When the first migration arrives in Gate 1, use two users: an owner that runs migrations, and an app user
  that can only read and write the tables it needs.
- **Re-tested:** 2026-12-23, still open, planned for Gate 1. The same query still returns `t`.
- **Re-tested:** 2026-12-23, fourth audit, fixed. From inside the app container, the server's own address logs in as `booking_app` with
  `rolsuper: false`. In a database made for this audit, that user could not create or drop tables, run programs, read files or
  password hashes, or choose a booking's id. What an SQL injection could still do, by design or by PostgreSQL's defaults:
  - Read every passenger's name, cancel every booking, and make a cancelled booking active again.
  - Store data without limit as large objects (`lo_from_bytea` worked), and connect to the `postgres` database and make temporary
    tables there.
  - Change its own password and time limits. This was tested with a throwaway user that has the same rights.
  - The owner's password is a separate gap, see SEC-020.
- **Re-tested:** 2026-12-24, fifth audit. Since migration 0002, `booking_app` can no longer bring a cancelled booking back: an `UPDATE` and a `MERGE`
  both failed with `a cancelled booking stays cancelled`, and it may not switch the trigger off. The rest of the list above still holds.

### SEC-003: anyone can make the server query the database, without limit, through /health

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/routes/health.ts` line 14, `src/db.ts` lines 8 and 9
- **Evidence:** Every `GET /health` runs a query on the same 10 connections that bookings will use, with no rate limit.
  300 requests at once all answered 200, but the slowest took 1.1 s for the client (235 ms inside the server), against
  43 ms for a single request. The pool was **not** exhausted at this size. A request that waits over 2 s for a connection
  gets a 503, so a larger flood should cause failures; that was not tested, to spare the other agents.
- **Attack:** During the rush an attacker floods `/health`, which needs no login, and real bookings queue behind it for a
  connection. `/health` may then report the database as down when it is only busy, and a host that restarts "unhealthy"
  servers would make the outage worse.
- **Suggested fix:** Before deploying, split it: a "live" check that does not touch the database, and a "ready" check that
  shares one query between simultaneous callers and remembers the answer for about a second. Keep the ready check private,
  and settle general rate limiting in Gate 4.
- **Re-tested:** 2026-12-23, still open, planned for Gate 4, and now shown to cause failures. 3,000 connections asking for `/health`
  for 6 s got 2,146 answers of 200, 854 of 503 and 69 refused connections. The log shows 854 times `timeout exceeded when
  trying to connect`: the pool was full while the database was fine. The service recovered by itself.
- **Gate 2:** 2026-12-29, still open. A buyer who loses a race now looks again, so the shared connections are busier. With 8 buyers at once who booked and
  cancelled the same berths, one round used 17 to 40 ms of connection time, against 11 to 17 ms with the code of Gate 1 (more of them also got a
  berth). One request made at most 12 queries. A flood is not much cheaper than before: on a full train the two versions cost the same.
- **Gate 3, step 2:** 2026-12-29, still open, with the same rating. Payments share the 10 database connections with everybody else. With 1,500 bookings waiting, all of 5
  payment messages still got a 200. With 4,000 waiting, two of 5 got a 500 after 2 s. The provider must then try again, and if the deadline passes meanwhile, a buyer who
  paid in time gets a refund instead of the berth. When Gate 4 settles overload, keep some connections for payments.
- **Re-tested:** 2026-12-30, sixteenth audit, fixed. `/health` has a connection of its own, and everybody who asks at the same moment shares one question: 19,293 answers cost at most 255 queries. With 1,000 connections asking, all 66,499 answers were 200, and
  bookings, payments and cancellations took 18 ms or less. It does not get stuck on an old answer: with the database frozen, nobody got a 200, and the 503 came after 2.5 s at most. The first 200 came at once when the database was back.

### SEC-004: container logs grow without limit

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `compose.yaml` lines 18 to 24 (the `db` service has the same gap)
- **Evidence:** The app container uses Docker's `json-file` log driver with an empty config, so there is no size limit.
  Each request writes two lines of about 195 bytes each, so a million requests is roughly 400 MB.
- **Attack:** An attacker sends cheap requests, even to addresses that do not exist, until the logs fill the disk.
  PostgreSQL shares that disk and stops accepting writes.
- **Suggested fix:** Add `logging: { driver: json-file, options: { max-size: 10m, max-file: "3" } }` to both services.
- **Re-tested:** 2026-12-23, fixed. Both containers run with `max-size=10m, max-file=3`. After a flood that wrote about 100 MB of log lines (calculated), the app's
  log held 19.8 MB and its oldest lines were gone. The limit has a side effect, see SEC-009.

### SEC-005: some rejected requests leave no trace in the logs

- **Severity:** Low
- **Status:** open
- **Location:** `src/errors.ts` lines 25 to 28, `src/app.ts` lines 16 to 28
- **Evidence:** `GET /%zz` answered `{"error":"Bad Request","code":"FST_ERR_BAD_URL","message":"'/%zz' is not a valid url
  component","statusCode":400}`, which is Fastify's own format and not ours. A 20 KB header (431) and slow requests (408)
  also skip our error handler. Searching the app's logs for these three errors found nothing. No internal details leak.
- **Attack:** An attacker probes with broken addresses, huge headers or slow requests. Nobody sees it in the logs, so the
  attack looks like unexplained slowness.
- **Suggested fix:** Set Fastify's `frameworkErrors` and `clientErrorHandler` so these answers use our format and are logged.
- **Re-tested:** 2026-12-23, twice, partly fixed, so still open. Bad addresses, 431, 408 and unreadable requests are now logged, and since
  the third audit the unreadable ones also show the client's address (but see SEC-015). What remains:
  - No `Host` header (400), `Expect: bogus` (417) and `CONNECT` (connection closed) still leave no log line. The severity
    stays Low: Node refuses all three before any of our code or the database is reached, so only the trace is missing.
  - 400, 408 and 431 answers from below Fastify's routes still use Fastify's format. This is cosmetic.
  - Tested on a throwaway server: listeners for `checkExpectation` and `connect` on `app.server`, and
    `requireHostHeader: false` with our own check in an `onRequest` hook, make all three visible.

### SEC-006: base images and CI actions are pinned to names that can be moved

- **Severity:** Low
- **Status:** fixed
- **Location:** `Dockerfile` line 1, `compose.yaml` line 3, `.github/workflows/ci.yml` lines 15 and 18
- **Evidence:** `actions/checkout@v7`, `actions/setup-node@v7` and both image tags can be pointed at different content by
  their publishers. The damage is limited today: the CI token can only read, is not left on disk, and there are no CI secrets.
- **Attack:** Someone who takes over a publisher's account moves the tag to a harmful version. The next build runs it,
  although nothing in this repository changed.
- **Suggested fix:** Pin the actions to a full commit SHA and the images to a `@sha256:` digest, with the version in a comment.
- **Re-tested:** 2026-12-23, fixed. GitHub reports the two pinned commits as `v7.0.1` and `v7.2.0` of those actions, and the
  digests in `Dockerfile` and `compose.yaml` match the images on this machine. Pins also stop security updates from arriving
  by themselves, and nothing here reports new versions yet, so they need a regular check.

### SEC-007: the app container has more freedom than it needs

- **Severity:** Low
- **Status:** fixed
- **Location:** `compose.yaml` lines 18 to 24
- **Evidence:** `docker inspect` shows a writable filesystem, no memory or process limit, no dropped capabilities and no
  `no-new-privileges`. The basics are good: it runs as user `node`, with no effective capabilities, and cannot write to `/app`.
- **Attack:** An attacker who gets code running in the server can save tools to `/tmp` and use up the machine's memory.
  That takes down the database next to it as well.
- **Suggested fix:** On `app`, set `read_only: true`, `cap_drop: [ALL]`, `security_opt: ["no-new-privileges:true"]`,
  `mem_limit` and `pids_limit`, then check that it still starts and shuts down cleanly.
- **Re-tested:** 2026-12-23, fixed for the app container. Inside it, writing to `/tmp`, `/app` and the home folder fails with
  `Read-only file system`, all capability sets are zero, `NoNewPrivs` is 1, and the limits are 512 MB and 100 processes. It
  was still healthy right after the SEC-003 flood, using 82 MB. Small leftovers: `/dev/shm` is writable but does not allow running
  programs from it, and Docker adds 512 MB of swap unless `memswap_limit` is set. A real container stop was not re-tested.

### SEC-008: the commit check can be missed, and does not read this file

- **Severity:** Low
- **Status:** open
- **Location:** `.claude/hooks/check-commit.mjs` lines 11 to 14, 24 and 34
- **Evidence:** Running the hook's pattern on sample commands: it misses `git "commit" -m x`, `git \` followed by a new line
  and `commit`, `git -c alias.ci=commit ci`, `git merge --no-ff topic` and `git cherry-pick abc`. It also never looks for open
  High or Critical findings, so that rule in `AGENTS.md` relies on Claude remembering it.
- **Attack:** This is a mistake waiting to happen more than an attack: Claude merges or cherry-picks, and untested code
  lands on `main`. An open High finding could be committed over in the same way.
- **Suggested fix:** Treat the hook as a reminder and make CI the real gate, with a required check on `main`. Have the hook
  also refuse to commit when this file has an open High or Critical finding.
- **Re-tested:** 2026-12-23, partly fixed, so still open. The hook now blocks `git "commit"`, `merge`, `cherry-pick` and
  `revert`, blocks on an open High or Critical finding, and blocks when it cannot read its input. What remains:
  - It still misses `git \` followed by a new line and `commit`, and aliases. It also misses `git -P commit`, `git pull`,
    `git rebase` and `git am`.
  - It lets the commit through if this file is missing, or if a finding is written as `**Severity**: High`.
  - `onFailure: block` is a documented setting, but needs Claude Code 2.1.295 or later. Older versions were not tested.
- **Re-tested:** 2026-12-23, fourth audit, still open. The hook has not changed, and misses the same commands as listed above.
  The GitHub repository is now public and holds the commits up to `9e3da0a`, on which CI ran and passed. GitHub's public
  API reports `main` as unprotected and without rules, so nothing there requires CI to pass before a change lands.

### SEC-009: one client can erase the log history in seconds

- **Severity:** Low (Medium once deployed)
- **Status:** open
- **Location:** `compose.yaml` lines 2 to 4, `src/logging.ts` line 10
- **Evidence:** Every request logs its full address, however long. 50 connections asking for a 15,000-character address for
  6 s got 6,912 answers of 404, which is about 100 MB of log lines by calculation. Only 30 MB is kept, so roughly 2,000 such requests replace everything.
  Afterwards the oldest line in the log was from the flood itself, and a test request sent minutes earlier was gone.
- **Attack:** An attacker breaks in or probes the service, then sends a few thousand requests with very long addresses. The
  log lines that would show what happened are deleted by the size limit.
- **Suggested fix:** Cut the logged address to about 200 characters with a `req` serializer. Once deployed, send logs to
  storage outside the container.
- **Re-tested:** 2026-12-23, improved but still open. A 15,000-character address is now cut to 200, so one request writes at most
  about 550 bytes instead of 15,000. Volume alone is still enough: 20 connections that sent short requests in batches got 77,800
  answers in 5 s, and afterwards the oldest line in the log was from that flood. By calculation, 30 MB is at most 55,000
  such requests. What remains is to store logs outside the container before deploying, and rate limiting (Gate 4).

### SEC-010: a client that hangs up is logged as a failure of the server

- **Severity:** Low
- **Status:** fixed
- **Location:** `src/errors.ts` lines 8 to 13 and 27 to 30
- **Evidence:** A `POST` that sent one byte of its body and then disconnected wrote
  `"level":50 ... "message":"aborted","code":"ECONNRESET" ... "msg":"request failed"` with a stack trace. Slow bodies closed
  by the time limit do the same. The error does not start with `FST_ERR_`, so it counts as our own failure.
- **Attack:** An attacker opens requests and drops them, which fills the error log and sets off any alert built on it. Real
  failures are then hard to find.
- **Suggested fix:** When `request.raw.errored === error`, the client's connection broke: log it at info level and send no
  answer. Tested on a throwaway server: this is true for a hang-up, and false for an `ECONNRESET` thrown by our own code.
- **Re-tested:** 2026-12-23, fixed. Against the running service, a hang-up, a connection reset, a broken chunk and a slow body all wrote
  `client went away` at info level, with no stack trace. An `ECONNRESET` thrown by our own code is still logged as an error.

### SEC-011: the route check does not stop undeclared fields in answers

- **Severity:** Low (High if a later route returns passenger data this way)
- **Status:** fixed
- **Location:** `src/route-rules.ts` lines 14 to 16 and 39 to 42
- **Evidence:** The rule says each route must declare what it answers, but only checks that some response is declared. In a
  throwaway app, a handler returned `{name, aadhaar}`. The `aadhaar` field reached the client when the route declared 200 but
  answered 201, used `additionalProperties: true`, or declared `200: {}`. A strict 200 schema removed it. On the input side,
  `patternProperties` and a route's own `validatorCompiler` also pass the check and let undeclared fields in. No route does
  any of this today.
- **Attack:** A later route returns a whole database row under a status it did not declare. Any client can then read columns
  that were never meant to leave the server.
- **Suggested fix:** Apply `isStrictObject` to every response schema (`/health` then needs `additionalProperties: false`), refuse `patternProperties` and custom compilers, and
  fail with a 500 when a route answers with a status it did not declare.
- **Re-tested:** 2026-12-23, fixed for every case above: an undeclared status gives a 500, and loose schemas, `patternProperties` and a
  route's own compilers stop the server from starting. `anyOf`, `oneOf`, `allOf`, `if` and `$ref` next to a strict schema did
  not get the extra field out either. Answers that skip the schema are a separate gap, see SEC-014.

### SEC-012: logs will hold personal data once there is any

- **Severity:** Low (Medium once real users exist)
- **Status:** fixed
- **Location:** `src/logging.ts` lines 10 and 17
- **Evidence:** Database errors are logged with all their fields. A test error shaped like PostgreSQL's duplicate-key error
  wrote `"detail":"Key (phone)=(0000000000) already exists."` to the log. Query strings are logged in full as well:
  `GET /%zz?token=SECRETQ` appears with its token. Clients never see either; the 500 answer stays generic.
- **Attack:** Someone who can read the logs, but not the database, collects phone numbers or tokens from them. Log copies
  usually have weaker protection and live longer than the database.
- **Suggested fix:** Log only chosen fields of database errors (`code`, `constraint`, `table`), and leave the query string
  out of the logged address. The serializer from SEC-009 can do both.
- **Re-tested:** 2026-12-23, partly fixed, so still open. The query string, `detail` and `where` are gone from the log. What remains:
  - PostgreSQL also puts values in the message, which is logged twice (message and stack). With the real database, text sent
    to an integer column logged `invalid input syntax for type integer: "PHONE-VALUE"`; dates and UUIDs do the same.
  - That message is not cut: a 100 KB value wrote 200 KB of log, which would also make SEC-009 much cheaper. No route passes
    client text to such a query today.
  - Values in the path are logged, such as `/passengers/PHONE-VALUE`, and so is anything after `#` in a raw request. Keep
    personal data and tokens out of paths.
  - Suggested: for a `DatabaseError` from `pg`, log `code`, `constraint`, `table` and only the `at ...` lines of the stack
    (checked: they do not hold the value). Cut every other message to a fixed length.
- **Re-tested:** 2026-12-23, fourth audit, fixed for the server's own log. Real PostgreSQL errors for a bad integer, UUID (110 KB of
  text) and date each wrote about 390 bytes without the value. A 100 KB message of our own wrote 730 bytes. After booking with
  a marked name, and sending broken JSON that contained it, the name was not in the log. Two gaps are now findings of
  their own: ids in the logged address (SEC-017), and the database's own log (SEC-019).

### SEC-013: a request still running 5 seconds into a shutdown loses its answer, but its work goes on

- **Severity:** Low (also once deployed, and with payments)
- **Status:** open
- **Location:** `src/app.ts` line 50
- **Evidence:** In a throwaway app, a 6.5 s request was running when the app closed. Its client was cut off after 5.2 s with
  no answer, and the pool (a stand-in for the real one) was closed. The handler kept running and finished 1.3 s later. The deadline itself is right,
  because Docker would kill the server soon after. The only route today is limited to about 2 s by the database limits.
- **Attack:** During a restart, a slow booking or payment is cut off halfway. The user sees an error and tries again, and may
  pay twice or hold two berths.
- **Suggested fix:** Keep every route's total time under 5 s. When bookings arrive, make repeating a request safe with an
  idempotency key, and do each change in one transaction.
- **Re-tested:** 2026-12-23, fourth audit, still open, and bookings now make it real:
  - Booking runs two queries. Each may wait 2 s for a connection and then run for 2 s, so one request can take about 8 s
    by calculation, which is more than the 5 s limit. With two tables locked in a test database, one took 3.5 s without waiting
    for the pool.
  - Five clients sent a booking and hung up 2 ms later. Three berths stayed sold. Those clients never got an id, so they cannot cancel,
    and trying again takes a second berth. Safe retries are planned for Gate 2.
- **Re-tested:** 2026-12-24, fifth audit, still open, and shown to sell twice. In a throwaway PostgreSQL where every save hung (it waited for a
  copy of the database that does not exist), a booking got a 500 after 2.6 s with `Query read timeout`. That is our own limit of 2.5 s. PostgreSQL's
  limit of 2 s did not fire, because it does not stop a save that is already waiting. The berth was sold all the same. Once
  saves worked again, the same request got a 201 for a second berth. A 500 therefore does not mean "not booked".
- **Re-tested:** 2026-12-29, eighth audit, almost fixed, but still open because of SEC-024. Every booking now carries an `Idempotency-Key`. In all of these
  cases one berth was sold, and a repeat with the same key gave its id in the end:
  - Saving took 4 s: the client got a 500 after 2.6 s. A repeat **during** the save got a wrong `just_sold` (SEC-024), a later one the booking.
  - Ten clients hung up after 2 ms: all ten berths were sold, and all ten repeats gave the booking. The running service did the same.
  - The server shut down and cut the client off after 5 s, while the booking was still being saved: a repeat at the next server gave the booking.
  - The database connection was killed during the save: nothing was sold, and a repeat booked once.
  - What a **new** key does: it sells a second berth. The first one stays sold, and only the old key can still find it. If the client has lost
    that key, nobody can cancel the booking, and it never expires. The same happens if the client corrects the name after a 500: the old key then
    gives 422 with the advice to use a new key. Our 500 answer does not say "repeat with the same key"; only the README does.
- **Re-tested:** 2026-12-29, ninth audit. The harm is gone for bookings, but the finding stays open for its first half: a request can still take longer than 5 s.
  - Still there: the server shut down 0.3 s after a booking arrived, and the client was cut off after 5.3 s without an answer. The booking was
    saved. A repeat at the next server gave that booking, and there was one row. Shorter waits are planned for Gate 4.
  - Fixed: saving took 4 s, the client got a 500 after 2.6 s, and a repeat **during** the save now got the booking. With a save of 6.5 s, the first
    two copies got a 500 and the next two the booking. Hang-ups and a killed connection also ended with one berth per key.
  - Our 500 answer still does not say "repeat with the same key". The README does.
- **Re-tested:** 2026-12-29, eleventh audit, with payments. The rating stays Low, also once deployed, because repeating a payment message is safe and the provider repeats by itself.
  - Saving took 4 s: the provider got a 500, and a repeat during the save and one after it got a 200. There was one payment, one confirmation and one event.
  - Ten senders hung up after 2 ms and repeated: ten bookings, each confirmed once.
  - It stays open because the total time still has no limit below 5 s (Gate 4). A payment message can wait four times, for up to 2 s each, by calculation.

### SEC-014: an answer sent as text skips the check for undeclared fields

- **Severity:** Low (High if a later route returns passenger data this way)
- **Status:** fixed
- **Location:** `src/route-rules.ts` lines 14 and 49 to 58
- **Evidence:** In throwaway apps, a route with a strict 200 schema sent the undeclared `aadhaar` field to the client when its
  handler returned `JSON.stringify(row)`, a buffer, a stream or a web `Response`. The same happened with a string under
  an undeclared 409, with `reply.serializer()`, with an `onRequest` or `onSend` hook that supplied the text, and with a
  plugin's `setSerializerCompiler` or `setReplySerializer`. A route's own `errorHandler` or `schemaErrorFormatter`, or a
  plugin's `setErrorHandler`, can also show an internal error message. A plugin's `setValidatorCompiler` lets undeclared
  input in, and `logLevel: 'silent'` hides a failure completely. A comment in the code warns about text and buffers, but
  nothing enforces it. No route does any of this today.
- **Attack:** A later route returns a row that is already JSON text, for example built by PostgreSQL's `json_agg` or read from
  a cache. Any client can then read columns that were never meant to leave the server.
- **Suggested fix:** Mark a reply in a `preSerialization` hook, and fail in an `onSend` hook when a non-empty answer has no
  mark. Tested in a throwaway app: strings and buffers then gave a 500, while objects, empty answers, redirects, 404s
  and `/health` still worked. It does not catch `reply.serializer()`. Also add `errorHandler`, `schemaErrorFormatter` and
  `logLevel` to `FORBIDDEN_OPTIONS`, and forbid the `set...` methods and `reply.serializer` with a lint rule.
- **Re-tested:** 2026-12-23, fourth audit, partly fixed, so still open. Text, buffers, both kinds of stream and a web `Response` now give a 500, also
  under an undeclared status or from an `onRequest` hook. `errorHandler`, `schemaErrorFormatter` and `logLevel` stop the server from
  starting. The lint rule catches `reply.serializer`, `setSerializerCompiler`, `setReplySerializer` and `setValidatorCompiler`.
  No route uses what remains:
  - A route's own `onSend` hook runs after our check. One that replaced the answer with text sent `aadhaar` to the client with a 200.
  - `reply.hijack()` with `reply.raw.end(text)` did the same.
  - A plugin's `setErrorHandler` and `setSchemaErrorFormatter` showed an internal message, and its `setNotFoundHandler` sent the undeclared
    field. The lint rule accepts all three, and `reply.raw`.
  - Suggested: add `onSend` to `FORBIDDEN_OPTIONS`, and add `setErrorHandler`, `setSchemaErrorFormatter`, `setNotFoundHandler`, `hijack` and
    `raw` to the lint rule, with an exception for `src/errors.ts`.
- **Re-tested:** 2026-12-24, fifth audit, almost fixed, but still open. Everything listed as remaining above is now refused, either when the server starts
  (`onSend` on a route) or by the lint rule (`setErrorHandler`, `setSchemaErrorFormatter`, `setNotFoundHandler`, `hijack`, `raw`). Schemas with
  `content`, `$ref`, `format: 'unsafe'`, a list of types or loose `items` stop the server as well. What remains:
  - `addHook('onSend', ...)` on the app or in a plugin still runs after our check. One that replaced the answer with text sent
    `aadhaar` to the client with a 200. A comment warns about it, but the lint rule accepts it. No such hook exists today.
  - Suggested: `no-restricted-syntax` with `CallExpression[callee.property.name='addHook'][arguments.0.value='onSend']`, allowed only in
    `src/app.ts` and `src/route-rules.ts`. Tested: it reports `onSend` and leaves `onRequest` alone.
- **Re-tested:** 2026-12-24, sixth audit, fixed. The lint rule now reports `addHook('onSend', ...)` in `src/routes/bookings.ts`, `src/server.ts` and `src/errors.ts`,
  also inside a plugin, and allows it only in `src/app.ts` and `src/route-rules.ts`. It is a guard against mistakes, not against intent: the name
  of the hook in a variable or between backticks, and `app['addHook'](...)`, still pass. Hooks of an installed plugin are not linted, so look for `onSend`
  before adding one. No code uses any of these today.

### SEC-015: every client has the same address in the log

- **Severity:** Low (Medium once deployed)
- **Status:** open
- **Location:** `src/logging.ts` line 11, `src/errors.ts` line 28
- **Evidence:** All requests from outside the container, readable or not, are logged with `"remoteAddress":"172.18.0.1"`,
  which is Docker's own network gateway. A load balancer in front of the service would have the same effect. A forged
  `X-Forwarded-For: 6.6.6.6` was correctly ignored.
- **Attack:** An attacker probes or floods the service, and the log cannot tell them from anyone else. A rate limit per address
  would treat all users as one, so the attacker could lock everybody out.
- **Suggested fix:** When the deployment is chosen, set Fastify's `trustProxy` to exactly the proxy in front of it, never to
  `true`, because then anyone can forge an address. Settle this before per-address rate limits in Gate 4.
- **Gate 2:** 2026-12-29, still open. Routes now see only the headers they declare. With `trustProxy` on, `request.ip` stays right, but inside a route
  `request.host` was empty and `request.protocol` was `http` instead of `https`, because Fastify reads both from the hidden headers. No route uses them today.
- **For Gate 5:** 2027-01-02, on `34e241e`. A request from the laptop with `X-Forwarded-For: 6.6.6.6` is still logged with `172.18.0.1`, so a forged address is ignored. But a balancer in a container will most likely see that same address for everybody outside. Then `X-Forwarded-For` names Docker's gateway, and a limit for each address still cannot tell clients apart on this laptop. So do not
  mark this as fixed because the header is set: test it with two clients that have addresses of their own. See [the plan of Gate 5](#the-plan-of-gate-5-read-before-it-is-built).

### SEC-016: a few buyers at the same moment stall every booking for seconds

- **Severity:** Medium (High once deployed)
- **Status:** fixed
- **Location:** `src/bookings.ts` lines 43 to 62, `src/db.ts` lines 8 to 10
- **Evidence:** Every buyer picks the same first free berth. Two inserts can then each wait for the other, and PostgreSQL ends such a
  deadlock only after a second. Against the running service, 5 rounds of 20 buyers at once gave 27 bookings, 66 times `just_sold` and
  7 answers of 500, the slowest after 2.1 s. The log shows code `40P01` (deadlock) twice and `57014` (over the 2 s limit) five times.
  The same code on a separate database:

  | Buyers at once | Rounds | Booked | `just_sold` or `sold_out` | 500 | Slowest |
  |---|---|---|---|---|---|
  | 2 | 20 | 30 | 8 | 2 | 1.1 s |
  | 20 | 20 | 113 | 184 | 103 | 3.1 s |
  | 200 | 4 | 98 | 166 | 536 | 3.3 s |

  Most of the 500s at 200 buyers are `timeout exceeded when trying to connect`: the waiting inserts hold all 10 connections.
  No berth was sold twice.
- **Attack:** An attacker without a login sends 20 bookings at once, again and again. All 10 database connections wait on each other, and
  most real buyers get an error although berths are free. A normal rush does the same without any attacker.
- **Suggested fix:** Add `ON CONFLICT ON CONSTRAINT no_berth_sold_twice DO NOTHING` to the insert. Tested on the separate database: no errors,
  the slowest took 29 ms with 20 buyers and 166 ms with 200. An empty result then means either `just_sold` or `sold_out`, so the code
  must tell them apart. Taking `pg_advisory_xact_lock` per run first also gave no errors, and all 20 buyers got a berth, but it
  makes them queue (slowest 279 ms and 766 ms). Which one to use belongs to the Gate 2 decision. Add a test with 20 buyers at once.
- **Re-tested:** 2026-12-24, fifth audit, fixed. Against the running service, 10 rounds of 20 buyers and 2 rounds of 60 gave only 201 and 409, and the
  slowest answer took 129 ms. In the throwaway database, 40 rounds of 2, 20 of 20 and 6 of 200 buyers gave no 500 either (slowest 1.8 s, with
  200). Neither did 40 clients that booked and cancelled mixed journeys for 8 s. No berth was sold twice. Most buyers in a race still
  get `just_sold` while other berths are free, which is a Gate 2 decision.

### SEC-017: a booking's id is the only permission, and it is written to the log

- **Severity:** Low (High once deployed)
- **Status:** open
- **Location:** `src/routes/bookings.ts` lines 59 to 65, `src/logging.ts` line 16
- **Evidence:** One client booked. A second one, with nothing but the id, got `200` from `GET /bookings/<id>` and
  `200 ... "status":"cancelled"` from `POST /bookings/<id>/cancel`, also with `Origin: http://evil.example`. The log holds the
  full address: `"url":"/bookings/01a2a3fc-9c71-776f-80e3-f7cc32f767b3/cancel"`. Ids cannot be guessed in practice, no route lists them,
  and no answer contains the passenger's name. `docs/STATE.md` states the missing sign-in.
- **Attack:** Someone who can read the log, or a copy of it, collects the ids. They then cancel those bookings and take the berths.
- **Suggested fix:** Now: log the route's pattern, `/bookings/:id`, instead of the address (`request.routeOptions.url`). Before deploying: sign-in, and
  a check in the SQL itself that the booking belongs to the caller, with the same 404 for "not yours" and "does not exist".
- **Re-tested:** 2026-12-24, fifth audit. The log part is fixed: after 84 bookings, and requests with an id in 20 differently written addresses, no
  whole id was in the log. Known addresses appear as `/bookings/:id`, others as their first 20 characters at most. At worst that is `/01a2a44b-bca1-7555-`, which
  leaves out the 62 random bits. The finding stays open for sign-in (Gate 6).
- **Gate 2:** 2026-12-29, still open for sign-in. The key of a booking is now a second way to its id, see SEC-025. Keys are not in the log of the server or of
  PostgreSQL.
- **Gate 3, step 2:** 2026-12-29, still open, with the same rating. Whoever has the id of a paid booking can now cancel a ticket that somebody paid for. The refund goes to
  the payer, but the berth is lost.
- **Gate 3, step 4:** 2026-12-29, still open, with the same rating. Here is a way to get ids without the log: `GET /payments` and `GET /passenger-messages` of the simulated outside world list them, with names, see SEC-037.

### SEC-018: one client can take every berth, and fill the database

- **Severity:** Low (High once deployed)
- **Status:** open
- **Location:** `src/routes/bookings.ts` lines 50 to 57, `src/bookings.ts` lines 43 to 55
- **Evidence:** On a separate database, one client that sent one request at a time took all 136 berths of the demo train in 1.2 s. Booking and
  cancelling in a loop made 245 rounds in 3 s, and all 245 cancelled rows stayed, passenger names included. Nothing removes
  them, and the server's database user is not allowed to.
- **Attack:** In the first second of the rush, a script books the whole train under invented names. Or it books and cancels all night until the
  disk is full.
- **Suggested fix:** Before deploying: a limit on active bookings per signed-in user and train, and rate limits (Gate 4). Decide how long
  cancelled bookings and names are kept, and let a separate job with its own database user remove them.
- **Gate 2:** 2026-12-29, still open. A key per booking limits nothing: one client with one connection again took all 136 berths, in 2.6 s on a busy laptop.
  The job that will remove old names must keep the row and its key. If the row goes, a late repeat books again.
- **Gate 3, step 1:** 2026-12-29, still open, with the same ratings. A hold costs nothing, so taking a whole train is still free. One client held all 136 berths
  in 1.3 s.
  - Until step 3 it is worse than before. After the deadline, cancelling all 136 holds answered 200 with `expired` and freed none, so both classes stayed
    `sold_out`. Only somebody with access to the database can free them. Do not deploy a version without the worker.
  - The worker will not solve it. With holds of 4 s, one client cancelled its holds shortly before the deadline and took them again, for 12 s. A rival
    who asked 361 times in that time got 36 berths, only in the short gaps. With holds of 5 minutes, 136 berths need only about one request a second, by calculation. A rate limit will not notice that, so the limit on active holds
    per user is the one that matters. It should count holds that are over but not yet ended.
- **Gate 3, step 3:** 2026-12-29, still open, with the same ratings. With the worker running, a hold that is over no longer blocks its berth: 72 holds had all ended 0.4 s after the last
  deadline. Taking a class again and again still works. With holds of 4 s, one client that renewed 72 holds for 9 s left a rival 18 berths in 296 tries, and 11 in 281 tries when it simply
  asked again. The limit on active holds per user is still what is needed. The one-command start does not run the worker yet, so there the earlier note still applies.
- **Gate 3, waitlist:** 2026-12-29, still open, with the same ratings, but worse. One client with 50 requests at a time joined one line 3,969 times in 30 s. Everybody whose turn comes gets a berth for 30 minutes without paying, instead of 5.
  By calculation, those 30 seconds block all 72 berths of the class for more than a day, with no further request. Meanwhile an ordinary booking in the other class took 189 ms in the middle and 1.9 s at worst, and 12 requests got a 500. The limit per
  user must count waiting bookings as well. A very long line does more harm than this, see SEC-035.

### SEC-019: the database's own log holds a password and personal data

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/migrate.ts` lines 26 and 62, `compose.yaml` lines 15 to 25
- **Evidence:** PostgreSQL writes a failed statement to its log, whole. The `db` container's log already held four times
  `ERROR: tuple concurrently updated` followed by `STATEMENT: ALTER ROLE booking_app LOGIN PASSWORD '...'`, with the password readable. The lock
  in `migrate()` counts per database, but users belong to the whole server. Two runners on different databases therefore got the lock
  at the same time, and the second one failed in this way (reproduced with a throwaway user).
  The same log also holds `DETAIL: Failing row contains (..., Asha, ...)` from a test, which is a whole booking with its name. The routes refuse
  such input first today.
- **Attack:** Someone who can read the database's log, but not the database, finds the server's password there and logs in with it. Names
  from failed inserts are there to read as well.
- **Suggested fix:** Start PostgreSQL with `log_min_error_statement=panic`, which leaves out the statement, and `log_error_verbosity=terse`, which leaves
  out `DETAIL`. Set the password only when it has to change, or send a SCRAM hash instead of the password. A value can still
  appear in the message itself, so keep checking input in the routes. These settings were not tested.
- **Re-tested:** 2026-12-24, fifth audit, fixed. A failed `ALTER ROLE ... PASSWORD` in the running database left only
  `ERROR: role "audit_nobody" does not exist` in its log, without the password. In the throwaway database, a refused row left no name. Twelve runners on
  four databases, with two different passwords, all succeeded. The server's user may not change either setting. What to remember:
  - The message itself can still hold a value: `invalid input syntax for type integer: "AUDIT-VALUE"`. The routes refuse such input first.
  - The settings live in `compose.yaml`, so a database that is hosted elsewhere needs them again.
  - The output of `setup.ts` is a separate gap, see SEC-022.
- **Gate 3, step 3:** 2026-12-29, still fixed for this `compose.yaml`. When setting the passwords failed, neither PostgreSQL's log nor the output of `setup.ts` held one, and passwords with quotes and SQL in
  them were stored as they are. With PostgreSQL's default setting (`log_min_error_statement=error`), the failed `ALTER ROLE` with the password was in its log again. With `log_statement=ddl`, which some
  hosted databases use, both passwords were there after every **successful** setup. Before using a hosted database, send a SCRAM hash instead of the password. Then no setting matters.

### SEC-020: the owner's password is public, and works from inside the app container

- **Severity:** Low (High once deployed)
- **Status:** open
- **Location:** `compose.yaml` lines 19 to 22, 39, 40 and 54
- **Evidence:** The passwords of both database users are written in this public repository, as values for local use. The app container does not get
  the owner's password in its settings, but it shares a network with the database. A script inside it logged in with the published
  owner's password and got `current_user: 'booking', rolsuper: true`. From outside, the port answers on this laptop only.
- **Attack:** An attacker who gets code running in the server reads the owner's password on GitHub. They are superuser again, and the limited
  user from SEC-002 no longer protects anything.
- **Suggested fix:** Before deploying: take both passwords from secrets outside the repository, with no default, so that a missing one stops the start.
  Use new values, do not publish the database port, turn `DEMO_DATA` off, and encrypt the connection if the database is on another
  machine. An owner that is not a superuser would be better still.
- **Gate 2:** 2026-12-29, still open. The benchmark logs in as the owner, a superuser. It creates, fills and deletes only databases named `booking_bench_<way>`,
  from a fixed list, so it cannot reach the tables of `booking`. But `migrate()` sets the password of `booking_app` for the whole PostgreSQL server, so the
  benchmark and the tests put the public password back. Never run them against a server with real data. The new `.env` file is ignored by Git and is not
  in the image, so it is a good place for the passwords. `DB_PORT` can move the port, but Docker refused every value that would open it to other machines.
- **Gate 3, step 2:** 2026-12-29, still open, with the same rating. The payment secret in `compose.yaml` is public as well. Whoever knows it confirms any hold without paying. Before
  deploying it needs a new random value from outside the repository, like the passwords. The check for 16 characters accepts 16 spaces, and would also accept the public value.
- **Gate 3, step 3:** 2026-12-29, still open, with the same rating. The worker's database password is a third public one. `setup.ts` refuses the same password for both users.
- **Gate 3, step 4:** 2026-12-29, still open, with the same rating. The secret between the worker and the outside world is one more public value. The `outside` container needs no database, but shares its network. From
  inside it, the published owner's password worked, as a superuser. A superuser can start programs in the database container (`COPY ... FROM PROGRAM 'id'` answered `uid=999(postgres)`), and that container has neither
  `no-new-privileges` nor a limit on processes. Suggested: a second network for `app`, `worker` and `outside`, without the database, and both settings for `db`.

### SEC-021: a passenger's name may contain invisible characters that change how it reads

- **Severity:** Low
- **Status:** fixed
- **Location:** `src/routes/bookings.ts` line 22
- **Evidence:** The name `A`, U+202E (turns the text direction around), `evil`, U+200B (invisible), U+2028 (line separator), `x<script>` got a 201.
  The pattern refuses control characters (`Cc`) but not these. No answer or log shows a name today.
- **Attack:** Someone books under a name that looks like another one on a ticket or an admin page. The checker reads a different name than the
  one that is stored.
- **Suggested fix:** Refuse U+2028, U+2029 and the direction characters U+202A to U+202E and U+2066 to U+2069. Keep U+200C and U+200D, because Indian scripts
  need them. Any later page must escape names, so `<` itself is not the problem.
- **Re-tested:** 2026-12-24, fifth audit, fixed. The name above now gets a 400, and so did 18 other names, each with an invisible, direction-changing, private-use or broken
  character. Names in Devanagari and with U+200C or U+200D still get a 201. Blanks other than the normal space (U+00A0, U+3000,
  U+2800) are accepted, which is harmless here. The pattern is not slow: a million characters took at most 98 ms without the length limit.
  With that limit in front of it, such a request was refused in 41 ms.

### SEC-022: a failed migration prints personal data

- **Severity:** Low (Medium once real users exist)
- **Status:** fixed
- **Location:** `src/migrate.ts` line 64, `src/setup.ts` line 10
- **Evidence:** In a throwaway database with two bookings under the same name, a new file `CREATE UNIQUE INDEX one_name ON bookings (passenger_name)` failed.
  `setup.ts` printed the whole PostgreSQL error, including `detail: 'Key (passenger_name)=(AUDIT-NAME) is duplicated.'` and the text of the file.
  PostgreSQL's own log held neither, thanks to SEC-019. Both existing files work, so nothing is printed today.
- **Attack:** A migration fails on the live service, and its output lands in the deployment log. Everyone who can read that log sees passengers' data,
  although they may not read the database.
- **Suggested fix:** Catch the error in `setup.ts`, print it through `logSerializers.err` together with the name of the file, and exit with 1. Do not
  attach the PostgreSQL error as `cause`, because Node prints that in full.
- **Re-tested:** 2026-12-24, sixth audit, partly fixed, so still open. A failed unique index or `CHECK` no longer shows the row, a wrong password or address does not
  show the password, and every failure ends with exit code 1. What remains:
  - `migrate()` copies PostgreSQL's message into its own error, and `logSerializers.err` prints the message of such an error. Two files still
    showed a name: `SELECT passenger_name::date` gave `invalid input syntax for type date: "AUDIT-NAME"`, and a `RAISE EXCEPTION` with a value gave
    `bad row AUDIT-NAME`. Neither existing file does this.
  - Suggested: throw `migration <file> failed` without PostgreSQL's message, and let `setup.ts` also print `logSerializers.err(error.cause)`. Tested in a
    copy: the name was gone in both cases, and the file, the code and the constraint were still shown.
  - PostgreSQL's own log keeps that message too (see SEC-019), so a migration should not put values into messages.
- **Re-tested:** 2026-12-27, seventh audit, fixed. In a throwaway database, twelve different failing files ran through `setup.ts`, among them casts to a date, an
  integer and a UUID, and a `RAISE EXCEPTION` with the name in its message, detail and hint. None showed the name. Each printed the name of the file and
  PostgreSQL's code, and ended with exit code 1. PostgreSQL's own log still keeps the message, as described above.

### SEC-023: the server's database user can block every migration, without an error

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/migrate.ts` lines 31 to 38
- **Evidence:** `migrate()` waits for a lock with a fixed, published number, and has no time limit. PostgreSQL lets every user take such a lock. While
  `booking_app` held it in a throwaway database, `migrate()` was still waiting after 8 s and had printed nothing. It finished as soon as the lock was
  released. The first lock is in the `postgres` database, which `booking_app` may connect to as well, so one held lock there stops the
  runners for all databases.
- **Attack:** An attacker who got into the server keeps the lock. The repaired version cannot start, because its migration step waits forever.
  A forgotten runner that hangs has the same effect.
- **Suggested fix:** `SET LOCAL lock_timeout` right after `BEGIN`, so that the step fails with a clear message, and
  `REVOKE CONNECT ON DATABASE postgres FROM PUBLIC`. Neither was tested.
- **Re-tested:** 2026-12-24, sixth audit, fixed: the wait now ends with an error. With `booking_app` holding the lock in `booking`, holding it in `postgres`, or in the
  middle of changing its own password, `setup.ts` stopped after 30 s each time, with exit code 1 and code `55P03` (lock not available). What to remember:
  - The user can still make every setup fail for as long as it keeps the lock. When that happens, end its connections with `pg_terminate_backend`, or stop
    the old server before the setup.
  - `REVOKE CONNECT ON DATABASE postgres FROM PUBLIC` is not needed for this finding: the user can take the same lock in `booking`, where it has to
    connect. It is still worth doing before deploying, because it stops the temporary tables from SEC-002 and keeps one service from blocking the
    setup of another on the same PostgreSQL. Tested: it locks `booking_app` out of `postgres`, and `setup.ts` still works.
  - The 30 s count for each statement. While an `ALTER TABLE bookings` waited behind an open transaction, a normal read of `bookings` also waited, and hit
    its limit of 2 s. On a live service, use a shorter limit for such a file.
  - A second runner now also fails if the first one needs more than 30 s. Running it again is safe.

### SEC-024: a repeated request can hear "other buyers were faster" about its own booking

- **Severity:** Low (Medium once deployed, or once there are payments)
- **Status:** fixed
- **Location:** `src/bookings.ts` lines 48 to 55
- **Evidence:** A copy of a request waits until the first copy is saved, and then has to look again to find that booking. It does so only if less than
  a second has passed. In a test database where saving took 1.5 s, the second copy got `409 just_sold`, "Other buyers were faster. Please try again.",
  3 times out of 3, while the berth was already saved under its key. The first copy got a normal 201. It also happens without slow saves: with 300
  buyers who each sent their request twice, two of them heard `just_sold` although they had a booking. With 150 buyers, nobody did.
- **Attack:** This is a trap for honest clients. In the rush a phone gets no answer and repeats, hears "other buyers were faster", and starts again with a new
  key, because the README asks for the same key only after a 5xx or no answer. The buyer now holds two berths and knows about one.
- **Suggested fix:** Before answering `just_sold`, look for the key once more, and if it has a booking, run the normal try again. Tested in a copy: the second
  copy then got the booking, a different name still got `key_reused`, and with 300 buyers nobody heard a wrong `just_sold`. Also say in the README and in
  the message that a repeat after `just_sold` keeps its key. Add a test with a save of 1.5 s.
- **Re-tested:** 2026-12-29, ninth audit, fixed.
  - With a save of 1.5 s, the second copy got the booking 3 times out of 3. The last look never books: a different name got `key_reused`, and a
    cancelled booking came back as cancelled, with one row.
  - In 405 pairs of copies that kept losing races on purpose, the last look found the booking 17 times that would have been a wrong `just_sold` before.
  - A copy can still be refused while the other one is running and books a moment later. In all 235 such cases that were timed (2 `just_sold`, 233
    `sold_out`), the refusal came first, so it was true when it was given. With 300 buyers who each sent two copies, this happened to 2 of 3,000 requests
    whose order was not recorded, and to none of the next 16,800.
  - For this, the client must keep its key. The `just_sold` message says so. For `sold_out` only the README does, since commit `acea610`.

### SEC-025: whoever knows a booking's key and details gets its id

- **Severity:** Low (Medium once deployed)
- **Status:** open
- **Location:** `src/bookings.ts` lines 63 to 64 and 84 to 87, `migrations/0003-one-booking-per-key.sql` line 6
- **Evidence:** Keys are shared by all clients. On the running service, a second client sent the key and details of the first one, got `201` with the same id, and
  cancelled the booking. With a known key, the details can be guessed: a wrong guess gives 422 and costs nothing. One connection found the name, class and
  journey after 1,810 guesses in 41 s. Random keys cannot be guessed, but the server also accepts `00000000-0000-0000-0000-000000000000`. The example key in the README
  is public, and sending that request returned a booking that someone else had made. The 422 itself shows nothing about the booking except that the
  key was used. The server's database user can read keys, but not change them.
- **Attack:** Someone finds a key in the log of a phone or a proxy, or a careless app uses keys that count up. They try common names until the
  server gives them the booking, and then cancel it.
- **Suggested fix:** Now: say in the README that a key must be random and kept secret, let its example make a new one, and refuse keys that are not UUID
  version 4 or 7. With sign-in (Gate 6): make the key unique per user, and look it up by user and key together, so that another user's key looks unused.
- **Re-tested:** 2026-12-29, ninth audit. The part for now is fixed, and the finding stays open for sign-in (Gate 6).
  - Fixed: the README asks for a random, secret key. The keys of all zeros, all ones and all `f`, and UUID versions 1, 5 and 6, get a 400. Versions 4 and 7 work, and
    capital letters count as the same key.
  - Still there: `00000000-0000-4000-8000-000000000001` is accepted, because the server cannot see whether a key is random. A second client with the key and
    the details still got the id and cancelled the booking. Wrong guesses still cost nothing: 247 in 5 s over one connection. Keys are not in the server's log.

### SEC-026: the database accepts any price and any deadline for a new hold, and a confirmation without a payment

- **Severity:** Low (Medium once deployed with payments)
- **Status:** fixed
- **Location:** `migrations/0004-holds.sql` lines 38 to 43, 54 and 64
- **Evidence:** The trigger only checks that a new hold has a price and a deadline, not what they are. Logged in as `booking_app`, these all worked:
  - A hold for 1 paisa instead of 45,000, and holds that end in the year 2999 or never (`infinity`).
  - `UPDATE bookings SET status = 'confirmed'` on a hold that nobody paid for. This is expected until step 2 of Gate 3 adds payments.
  - Cancelling with an invented time, 1970.
  - Confirming a hold 3 s **after** its deadline, when the API already called it `expired`. The trigger uses `now()`, which stays at the start of the transaction, and
    nothing limits how long a transaction of `booking_app` may stay open.

  The API itself does none of this. It works out the price and deadline in the database, and refuses a body with a price, a deadline or a status.
- **Attack:** Someone who can run SQL as the server, through a mistake in our code or the public password (SEC-020), holds berths for 1 paisa and for ever, or confirms
  them without paying. The database is meant to be the second wall behind our code, and here it would not stop them.
- **Suggested fix:** Let the trigger look up the price in `fares`, refuse a deadline more than an hour away, and set the time of a cancellation itself. In step 2, let the
  database refuse a confirmation without a stored payment of the right amount, except for bookings from before Gate 3. Keep the payment's transaction short, and give `booking_app` an
  `idle_in_transaction_session_timeout`.
- **Re-tested:** 2026-12-29, eleventh audit, on commit `f1fc2b8`, fixed. As `booking_app`:
  - The database sets the price itself (45,000 and 120,000 for the two classes), and writing one is refused. So are deadlines in the past, more than an hour away, or `infinity`, and a
    time of cancellation.
  - A confirmation was refused without a payment, with 1 paisa, and with the payment of another booking. A used payment cannot be exchanged or removed.
  - In a transaction from before the deadline, confirming and cancelling 1 s after it changed nothing.
  - What is left, for somebody who already has SQL access: they can invent a payment (known). They can also write a refund for a payment that is in use: the booking stayed
    `confirmed`, and cancelling it through the API then failed. The worker of step 3 should pay a refund only if no active booking uses the payment, and take the
    booking and the amount from `payments`, not from the outbox row. `idle_in_transaction_session_timeout` is still not set.
- **Gate 3, step 3:** 2026-12-29. The rest named above is mostly closed: the database refuses a refund for a payment that a booking is using, whatever booking the refund names. The other
  way round still works for somebody with SQL access: a payment whose refund was already noted as paid could be used for a hold afterwards. See SEC-031.

### SEC-027: a few hundred slow senders can fill the server's memory

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/app.ts` line 20, `src/routes/payments.ts` line 35
- **Evidence:** No route sets a limit for the size of a body, so Fastify's 1 MB applies, although a payment message or a booking needs less than 1 KB. The server keeps an
  unfinished body in memory for up to 10 s, and the signature can be checked only at the end. 250 connections that each sent all but the last bytes of 1 MB raised the
  server's memory from 87 to 350 MB, on `/payments/messages` and on `/bookings` alike. The container may use 512 MB, so about 450 connections should be enough to
  have it killed, by calculation. The booking route has had this since Gate 1. A flood of small, wrongly signed messages (880 a second) did no such harm, and never reached the database.
- **Attack:** Someone opens a few hundred connections, sends almost a megabyte on each, and stops. The server runs out of memory and restarts in the middle of the rush, and
  nobody needs a secret for that.
- **Suggested fix:** Set `bodyLimit` for the whole app to a few kilobytes, such as 4 KB, and add a test that a larger body gets a 413. Limit the number of connections in Gate 4.
- **Re-tested:** 2026-12-29, thirteenth audit, fixed. The limit is now 4,096 bytes for every route. 250 senders of 1 MB got a 413, announced or in chunks, and 250 unfinished bodies of
  4,095 bytes were held. The server's memory went from 91 MB to 126 MB at most, instead of 350. A booking of 4,096 bytes still works, and one of 4,097 gets a 413.

### SEC-028: a payment can be lost because of how its booking id is written

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/routes/payments.ts` line 17
- **Evidence:** The format `uuid` also accepts `urn:uuid:` in front of an id. The booking routes stop this with a maximum length, but the payment message has none. A correctly signed
  message with `urn:uuid:<id>` got a 500, because PostgreSQL refused it (`22P02`). Nothing was stored: no payment, no confirmation, no refund. A repeat gets the same. A
  signed message with any other unreadable booking id gets a 400, also without a trace of the payment. I6 promises a refund for every payment that is not used.
- **Attack:** This needs a provider that passes on the booking id as the buyer typed it. The buyer's money is taken, and the provider repeats a message that can never succeed, so nobody
  refunds it.
- **Suggested fix:** Give `bookingId` a `maxLength` of 36, as in the booking routes. For a signed `payment.succeeded` that we cannot use, log an error with the payment's number,
  so that somebody can pay it back, and tell the two cases apart in decision 0017.
- **Re-tested:** 2026-12-29, thirteenth audit, fixed. Eight kinds of unreadable booking ids (with `urn:uuid:`, in braces, empty, with a zero byte, 3,500 characters, SQL) got a 200. Each payment was
  stored with one refund, also after a repeat, and an error in the log names the payment. A signed message that cannot be stored at all, such as one with the amount 0, gets a 400 and an error in the
  log. That payment is not refunded by itself, so somebody has to read the log. Unsigned messages do not cause such an error.

### SEC-029: refunds and messages do not prove that they come from us

- **Severity:** Low (Medium once deployed; High before the requests were signed)
- **Status:** fixed
- **Location:** `src/jobs.ts` lines 53 to 66, `src/config.ts` line 55
- **Evidence:** The payment provider must sign what it sends to us, but what the worker sends is not signed. A test program received
  `{"eventId":"...","paymentId":"p","amountPaise":5}` on `/refunds`, with no signature, key or password in the headers. The provider cannot tell this from a request by anybody else.
  `OUTSIDE_URL` may also be plain `http` to any machine, and the passenger's name is in the messages. And any answer from 200 to 299 counts as "paid back": a web server's welcome page did.
  Today no real money moves, and nothing receives these requests yet.
- **Attack:** A passenger who can reach the provider asks for a refund of their own payment, gets the money back and keeps the ticket. Or a wrong address leads to a program that says 200 to
  everything, and refunds are marked as done that nobody paid.
- **Suggested fix:** Sign every request as the provider does, with the time and the exact bytes, but with a second secret, so that a message in one direction cannot be used in the other. Let the simulated
  provider refuse the rest. Mark a refund as done only if the answer names its `eventId`. Refuse `http` unless the other program is on the same machine or in the same Compose network.
- **Re-tested:** 2026-12-29, thirteenth audit. The worker's part was fixed, and two things were left.
  - Fixed: every request carries a signature over the time and the exact bytes. Another body or a time 301 s ago makes it invalid. A job is done only if the answer is a success and repeats its
    `eventId`: a welcome page, an empty answer, another id, a list, and the right id with a 500 all failed. Answers over 1,000 bytes, also when compressed, were dropped at once.
  - Left: whoever receives the requests must check the signature and ignore an `eventId` that it has seen. An old request can be sent again for 5 minutes, and only that check makes it harmless. Nothing receives them yet
    (step 4).
  - Left: `http://provider.example/` is still accepted. Anybody on the way can then read the names, and answer with the `eventId` that they just read, and the refund counts as paid. `docs/STATE.md`
    names it for the time before deploying. A check at the start would be safer.
  - Nothing checks that `OUTSIDE_SECRET` differs from `PAYMENT_SECRET`: the worker started with the public value of the other one. Today that does no harm. Our own refund request, sent back to
    `/payments/messages` with the same secret, got a 400. To make it harmless for good, put the direction into the signed bytes, such as `refund.` before the time.
- **Re-tested:** 2026-12-29, fourteenth audit, fixed.
  - The simulated outside answered 401 to a job without a signature, with one that was 302 s old, with one made with the other secret, and with one made for payments. The same job twice was counted once.
  - The signature now covers its purpose, so our server refused a job's signature even when it was made with the payment secret. The simulated outside does not start if both secrets are the same.
  - The worker's settings refuse `http://provider.example/`, `http://8.8.8.8`, and the same address as one number or in IPv6. Plain `http` is left for this machine and for names without a dot, such as `outside`.
  - To remember: the simulated outside forgets the ids it has seen when it restarts. A real provider must keep them, or a repeat after a restart is paid twice.

### SEC-030: a password in OUTSIDE_URL is written to the log, and stops every job

- **Severity:** Low
- **Status:** fixed
- **Location:** `src/config.ts` line 55, `src/jobs.ts` line 60
- **Evidence:** The worker starts with `http://user:geheim-password@127.0.0.1:1/`, but `fetch` refuses such an address. So no job can be sent, and each try logs
  `Request cannot be constructed from a URL that includes credentials: http://user:geheim-password@...`. A path without `/` at the end is dropped as well, without a word: `http://host/api` sends to
  `/refunds`.
- **Attack:** Somebody sets up the provider's address with a password in it, as many services give it. Everyone who may read the log then knows the password, and no refund is paid until somebody notices.
- **Suggested fix:** Let `readWorkerConfig` refuse an address with a user, password, query or fragment, or a path that does not end in `/`, without repeating the value.
- **Re-tested:** 2026-12-29, thirteenth audit, fixed. With a user, password, query or fragment in the address, the real worker stopped at once with exit code 1, and its output did not hold the
  password. `http://h/api` now leads to `http://h/api/`. Wrong answers, the address, the secret and signatures were not in the log either.

### SEC-031: the server's database user can make refunds disappear, or stop all jobs

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `migrations/0006-worker.sql` line 9, `src/jobs.ts` lines 39 to 43
- **Evidence:** The server and the worker log in as the same user, `booking_app`. It cannot change what a job is about, but these all worked:
  - Marking a refund as done that was never sent, and making it open again.
  - Delaying a refund for ever, with `next_try_at = 'infinity'`.
  - Setting one job's `attempts` to 2,147,483,647 or to a large negative number. Taking jobs then failed with `integer out of range` or `underflow`, so this one row stopped **every** message
    and refund.
  - Writing a refund for an unused payment, marking it as done, and then using the payment to confirm a hold.
- **Attack:** Someone who can run SQL as the server, through a mistake in our code or the public password (SEC-020), stops all refunds, and nothing in the tables looks wrong. The server is
  the part that the internet can reach, and it never needs these rights.
- **Suggested fix:** Give the worker a database user of its own, and only that one `UPDATE` on the outbox. The worker then needs no rights to insert payments or bookings. Add
  `CHECK (attempts BETWEEN 0 AND 1000000)`, let a trigger refuse to reopen a finished job, and refuse a confirmation with a payment that has a refund.
- **Re-tested:** 2026-12-29, thirteenth audit, fixed as it was reported. `booking_app` can no longer change any job. The worker's user can, because that is its work, but `attempts` outside 0 to 1,000,000 is
  refused, a job with 1,000,000 can still be taken, and a finished job cannot be reopened. Using a payment that has a refund is refused, with one way around it, see SEC-034.

### SEC-032: a message program that hangs also holds up the refunds

- **Severity:** Low
- **Status:** fixed
- **Location:** `src/jobs.ts` lines 4 and 74 to 91
- **Evidence:** Messages and refunds share one queue. The worker takes 10 jobs and waits for all of them before it takes more. With 60 messages to a program that never
  answered, and a refund program that was fine, the refund behind them went out after 30.5 s. Every 100 such messages add about 50 s, and each of them comes back at least every 5 minutes, so
  from about 600 of them on the worker does nothing else, by calculation. Nothing is lost, only late. Filling the queue on purpose is weak while both programs answer: 1,200 payments of 1 paisa for one hold
  made 1,200 refunds, and the confirmation behind them went out 6.6 s later.
- **Attack:** The message service has a bad hour just after the rush, when hundreds of confirmations wait. Everybody who is owed money waits as well, although the payment provider works.
- **Suggested fix:** Let messages and refunds each have their own loop, as ending holds has already. Limits on jobs for one booking can wait for Gate 4.
- **Re-tested:** 2026-12-29, thirteenth audit, fixed. With 60 hanging messages, a refund went out after 0.4 s instead of 30 s, and the other way round it was the same. With 600 refunds waiting, a message went
  out after 0.4 s. A program that hangs still slows its own kind down to about 4 jobs in 5 s.

### SEC-033: a paid booking can be cancelled in the database without a refund, and the worker's user can do it to every booking

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `migrations/0008-worker-user.sql` lines 10 and 46 to 89
- **Evidence:** Decision 0011 says that the worker's user can end holds and work through the jobs, and nothing else, because both users share the right to change a status and a hold can only expire
  when it is over. But that right covers more than `expired`. Logged in as `booking_worker`, `UPDATE bookings SET status = 'cancelled'` worked on a paid booking and on a hold that was still
  running. The berth was free again, no refund and no message were written, and cancelling through the API afterwards wrote none either. `booking_app` can do the same. Our own code always
  writes the refund, so this needs SQL access. The other steps were refused: the worker's user could not confirm, or expire a hold too early.
- **Attack:** Someone who takes over the worker, which the internet cannot reach, cancels every booking of a train with one statement. All berths are free again, and those who paid have neither a ticket nor
  their money.
- **Suggested fix:** Let the trigger refuse every step but `expired` for `booking_worker`. For both users, let the database write the refund itself when a paid booking is cancelled, or refuse at the end of
  the statement if there is none, as I6 promises. Correct the sentence in 0011.
- **Re-tested:** 2026-12-29, fourteenth audit, fixed, with migration 0009 and again with 0010. `booking_worker` could not cancel a paid booking, a hold or somebody who waits, also not through `SET ROLE`, `MERGE` or a `DO` block.
  `booking_app` can cancel, and the database then writes one refund and one message, also through `ON CONFLICT DO UPDATE`. It could not go around that in two steps (paid to held, paid to expired) or by dropping
  the payment. No foreign key changes rows by itself, and no trigger is switched off.

### SEC-034: a payment can still be both used and refunded, in a transaction with an older view

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `migrations/0008-worker-user.sql` lines 31, 32, 39 and 80
- **Evidence:** Using and refunding a payment lock it first, and then look at what the other one did. That works in the normal mode of PostgreSQL (`READ COMMITTED`): in both orders the second one was refused. But
  `booking_app` may choose the mode. In `REPEATABLE READ` and in `SERIALIZABLE`, the look shows the time when the transaction began, and a lock alone does not cause an error there. In both modes and both orders, both
  steps were saved: one booking confirmed, and one refund for the same payment. It also worked after the worker had noted the refund as paid. If the booking is confirmed before the refund is sent, the
  worker's second look still stops the refund. Our own code never chooses a mode, and 60 rounds of payments and cancellations at the same moment through it were all right.
- **Attack:** Someone who can run SQL as the server pays for their hold, and stores that payment and a refund for it themselves, before the provider's message arrives. Once the money is back, they confirm the hold with
  the same payment from an older transaction, and have the ticket and the money.
- **Suggested fix:** Keep the outcome in one place that both steps must change, such as a column `outcome` in `payments` that a function sets from empty to `used` or `refunded` with an `UPDATE`. PostgreSQL
  then refuses the second one in every mode. Or let both triggers refuse any mode but `read committed` (`current_setting('transaction_isolation')`). Neither was tested.
- **Re-tested:** 2026-12-29, fourteenth audit, fixed, with migration 0009 and again with 0010. In all four modes and both orders, a payment was never both used and refunded. Changing the mode inside a transaction or a savepoint was refused.
  Giving the lock back with a savepoint, and doing both steps in one statement, one block or one `MERGE`, did not work either.

### SEC-035: a long line stops the end of every hold, on all trains

- **Severity:** Medium (High once deployed)
- **Status:** fixed
- **Location:** `src/jobs.ts` lines 4 and 32 to 41, `migrations/0010-waitlist.sql` lines 108 to 142
- **Evidence:** The worker ends up to 100 holds in one statement, and for each freed berth the database looks through the line for that class. On one processor, with 72 overdue holds, a round took about 0.8 s
  with 10,000 people in line. With 60,000 it failed after the limit of 2 s, and so did all six rounds: `canceling statement due to statement timeout`. The limit is reached somewhere from 30,000 on. Nothing is saved then, and the next round
  takes the same 100 holds. An overdue hold in another class was in the same round, and never ended. Its buyer cannot cancel it either, because it is over (200, still `held`). One client joined about 130 times a second, so
  60,000 take about 8 minutes. A single cancellation is no problem: at most 154 ms with 150,000 in line.
- **Attack:** A script takes all berths of a class and then joins its line 60,000 times. When its holds are over, the worker gets stuck for good, and no unpaid berth on any train is ever sold again.
- **Suggested fix:** End fewer holds in one statement. With 10 instead of 100, all 72 ended in 3 s, the slowest round took 0.5 s, and none failed. After a round that fails, try the holds one by one, so that a bad one cannot hold up
  the others. Before deploying: a limit for the length of a line, and for each user (SEC-018).
- **Re-tested:** 2026-12-29, fifteenth audit, fixed as it was reported. With two processors, 72 overdue holds beside 60,000 people in line ended in 57 ms, and 100 beside 150,000 in 108 ms. A class that fails no longer stops the others. What is left:
  - Many short journeys can still make a class fail for good, see SEC-040. More than about 30 classes that fail can hold up one that failed only once, see SEC-041.
  - Four connections that cancelled an overdue hold again and again kept it locked, so the worker skipped it, and its class rested. That hold was still there after 22 s. In 100 s of this, 18 holds of other buyers in the class ended
    within a second. By reading the code, somebody else's berth can wait a minute at most.
- **Upgrade:** migration 0011 changed no booking. In 40 rounds with the old and the new server at the same time, nobody waited while a berth was free.

### SEC-036: a database user that keeps one turn stops the end of every hold

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `migrations/0010-waitlist.sql` lines 35 and 36, `src/jobs.ts` lines 32 to 41
- **Evidence:** `take_turn()` is a lock that every database user can take, with the function or with `pg_advisory_lock`. While `booking_app` or `booking_worker` kept it for one class of one train, cancelling a berth and joining the line there got a
  500 after 2 s. All three rounds of the worker failed too, and an overdue hold on another day's train did not end. A lock taken for the session was still there after 6 s without a transaction, so the limit for idle
  transactions does not help. Everything worked again as soon as the connection was closed.
- **Attack:** Someone who can run SQL as the server or the worker opens one connection and takes one lock. From then on, no hold that is over ends on any train, until somebody closes that connection.
- **Suggested fix:** As in SEC-035, do not let one train hold up the others. To close the rest, lock a row that only the owner may lock, as `lock_payment()` does. Taking away the right to call `take_turn()` is not enough. If it happens,
  `pg_locks` shows the connection, and `pg_terminate_backend` ends it.
- **Re-tested:** 2026-12-29, fifteenth audit, fixed as it was reported. The worker's user can no longer take a turn, and neither user can read, lock or change `lines`. `booking_app` can still keep a turn for as long as its connection is open, because it needs
  the right for joining. That now costs only this class: cancelling a berth and joining got a 500 after 2 s, while giving up waiting, and everything in the other class, still worked. With 30 people trying to join that line, one ordinary booking took 1.8 s.
  - With turns of many classes, see SEC-041.
  - New, and harmless today: `take_turn()` takes any text as the class. One statement of `booking_app` made 20,000 rows in `lines`, which it cannot remove. A `CHECK` on the four classes would stop that.

### SEC-037: a web page can pay through the simulated provider, and perhaps read all booking ids and names

- **Severity:** Low (High if the simulated provider is ever deployed)
- **Status:** fixed
- **Location:** `simulated/outside.ts` lines 70 to 101, `src/app.ts`
- **Evidence:** Neither program looks at the `Host` or the `Origin` of a request.
  - Another site: `POST /pay` with `Origin: https://evil.example` and `content-type: text/plain`, which browsers send without asking first, got a 202, and the booking was `confirmed`. `POST /bookings/<id>/cancel` from another site got a 200.
    For both, the page has to know the id. Booking needs JSON and an own header, and the question that a browser asks first got a 404.
  - DNS rebinding, where the attacker's own name suddenly leads to 127.0.0.1: with `Host: evil.example`, `GET /payments` listed whole booking ids and `GET /passenger-messages` the names. Our server booked and cancelled with that `Host` too.
  - These were requests as a browser would send them, not a real browser. Some browsers may ask the user before a page may reach this machine.
- **Attack:** Someone who runs this on their laptop opens a bad web page. The page reads the list of payments and cancels every booking in it.
- **Suggested fix:** Answer only if `Host` is `127.0.0.1`, `localhost` or the name in the Compose network, and take `/pay` only as `application/json`. On our server, a list of allowed hosts from the settings stops the same trick. Never deploy the simulated provider, as
  `docs/STATE.md` says. Its code is in the server's image, but does nothing there unless it is started.
- **Re-tested:** 2026-12-29, fifteenth audit, fixed. Both programs answered 400 to `evil.example`, `localhost.`, `127.0.0.1.evil.example`, `0.0.0.0`, an empty `Host` and none at all, on every address including `/health`. They answered to `localhost`,
  `127.0.0.1` and `[::1]`, with any port. `X-Forwarded-Host` changes nothing. `/pay` takes only `application/json` (415 for text, forms and none), and the browser's question before it gets a 404. Bad values of `ALLOWED_HOSTS` stop the server.
  Two `Host` headers, or a whole address in the first line, can still show another name, but a browser sends neither. A page that knows a booking's id can still cancel it (SEC-017).

### SEC-038: a few thousand requests stop the simulated provider, and it forgets every payment

- **Severity:** Low (does not apply once deployed, if a real provider takes its place)
- **Status:** fixed
- **Location:** `simulated/outside.ts` lines 28, 36 and 57
- **Evidence:** It keeps every order for ever, with a `bookingId` of any length. A long one makes its message larger than the 4,096 bytes that our server takes, so the server says 413, and the provider repeats that for ever, in up to
  10 copies. With fewer than 1,500 such orders it used a whole processor, and `GET /health` had no answer after 20 s. Docker showed `unhealthy`, but does not restart it for that. Separately, about 55,000 orders in 28 s
  ended it with `JavaScript heap out of memory`. Docker started it again, and it had forgotten all payments that our server had not heard of. Our own server kept booking in 15 ms. 14 broken bodies and
  12 odd requests did not crash it.
- **Attack:** A web page or a program on this laptop sends such orders. Payments get lost, and refunds and messages have to wait until somebody restarts the provider.
- **Suggested fix:** Take only a `bookingId` of at most 100 characters, keep only the fields that are needed, and stop repeating after a 4xx answer. Say no (503) above some thousand orders.
- **Re-tested:** 2026-12-29, fifteenth audit, fixed. A `bookingId` of 101 characters gets a 400, other fields are not kept, and after a 413 each copy was sent once. With 7,929 orders of 10 copies in 22 s, it kept working. With a server that
  always answered 500, it became slow, but was normal again 2.4 s after the server recovered. By reading, it says 503 from 10,000 orders on, until somebody restarts it. That is fine for a simulation.

### SEC-039: a new server on old tables cancels paid bookings without a refund

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/bookings.ts` lines 155 to 163, `src/server.ts`
- **Evidence:** Since `74fb762` the database writes the refund, and the server relies on it without checking that migration 0009 is there. The server of that commit, on tables up to 0008, cancelled a paid booking with a 200, and wrote no refund and no message.
  Applying 0009 and cancelling again did not repair it. With 0010 this cannot happen to that extent any more: the current server got an error for every booking on tables up to 0009. The other way round is safe: the old server on
  tables with 0009 got a 500 for cancelling, the booking stayed paid, and the new server then cancelled it with one refund. Compose runs the migrations first, so today it cannot happen by itself.
- **Attack:** This is an accident, not an attack. A new version goes live before its migration, and everybody who cancels in that time loses their money without any error.
- **Suggested fix:** Let the server and the worker check at the start that the newest migration they need has been applied, and stop if not. A query that finds cancelled bookings with a payment and no refund belongs into the regular checks.
- **Re-tested:** 2026-12-29, fifteenth audit, fixed. On tables up to 0008, up to 0010 and on an empty database, server and worker stopped within 0.4 s with exit code 1 and named the missing migration. The server never listened. One migration more than needed is fine.
  If the database comes up after the server, the check follows within about a second: with old tables, the server stopped after 0.3 s, and had answered 9 requests to `/health` by then. Both users can read only the names in `migrations`.

### SEC-040: on a train with many stops, short journeys stop the end of holds in one class

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/jobs.ts` lines 4 and 45 to 51, `migrations/0011-shorter-turns.sql`, function `give_to_the_line()`
- **Evidence:** One berth that was held for the whole trip can serve a short journey between every two stops. On a train with 40 stops, one round of 72 holds has to give out 2,808 berths, and that takes more than the 2 s that a statement may take. All
  tries failed, nothing was saved, and the next try takes the same holds. On empty tables, with two processors, 72 overdue holds took 0.4 to 0.5 s with 10 stops, 1.0 to 1.5 s with 20, and 1.9 to 2.0 s with 30. With 40 and 60 stops, every try failed. With other
  work on the laptop, 20 and 30 stops failed too. Other classes and trains go on. The demo train has 4 stops.
- **Attack:** A script holds all berths of a class for the whole trip, and joins its line with 2,808 short journeys, which takes less than half a minute. When the holds are over, no unpaid berth of that class is ever free again.
- **Suggested fix:** After a round that fails, try half as many holds the next time, down to one. With 40 stops, 10 holds a round worked (at most 1.5 s), and so did one. With 100 stops, 10 failed, and one hold a round worked except for one try of 16.
  The limits per user and per line (SEC-018) make it harder as well.
- **Re-tested:** 2026-12-30, sixteenth audit, fixed. With 40 stops, 72 holds and 2,808 short journeys in line, all had ended after 11.3 s, and 100 holds with 3,900 after 16.3 s. With 100 stops and 7,128 journeys it is slow but goes on: 32 of 72 had ended after 46 s.
  Somebody can make the worker go class by class on purpose, but it costs the others little. With a new class of this kind every 9 s, the holds of 66 other trains ended after 1.1 s in the middle and 4.7 s at worst. In that mode, 500 classes took 2.7 s
  instead of 0.1 s.

### SEC-041: beside many classes that fail, one that failed once waits too long

- **Severity:** Low
- **Status:** fixed
- **Location:** `src/jobs.ts` line 42
- **Evidence:** Classes that have failed are tried in the order of their oldest deadline. Each failure takes 2 s, and each class comes back after a minute at the latest. So about 30 failing classes fill the whole minute. While `booking_app` kept the turns of 40
  classes, a class that had failed only once had not ended its holds after 88 s. With 20 it took 2 s. A class that has never failed took less than a second in both cases, but when the failing ones are new as well, each of them first costs 2 s.
- **Attack:** Someone who can run SQL as the server keeps the turns of 40 classes, or uses SEC-040 on 40 classes. Then a class that once had bad luck keeps its unpaid berths blocked, although nothing is wrong with it any more.
- **Suggested fix:** Among classes that have failed, take the one whose last try is the longest ago, not the one with the oldest deadline. Then each of them gets its turn. Not tested.
- **Re-tested:** 2026-12-30, sixteenth audit, fixed as it was reported. Beside 40 classes that had failed for minutes, one that had failed before ended its holds 4.2 s after its turn was free, and one that had never failed after 3.8 s at most.
  What is left is the first round. If all 40 are blocked for the first time, each costs 2 s, so another class waited 84 s, and one that failed right after them another 81 s. That needs SQL access as `booking_app`. With `lock_timeout` at 200 ms for the
  worker, as the sales already have it, both took less than 9 s.

### SEC-042: sixty connections of one client keep everybody from cancelling, reading or booking

- **Severity:** Medium (High once deployed)
- **Status:** open (joining and the full-train flood are handled, the read flood is not)
- **Location:** `src/db.ts` lines 36 to 41 and 53 to 57, `src/routes/bookings.ts` lines 64 to 78
- **Evidence:** Each kind of work now has a few connections, and once 50 requests wait for them, the next one is refused at once. So whoever keeps 50 waiting shuts out everybody else. During each flood, 40 other requests of each kind were sent, for other
  trains:

  | Flood | Before, `5e5d14e` | Now |
  |---|---|---|
  | 60 connections join one line | all reads and cancellations 200, 132 ms at most | **all 40 reads and all 40 cancellations 503** |
  | 60 connections read unknown ids | all 200, 96 ms at most | 34 of 40 reads and 37 of 40 cancellations 503 |
  | 60 connections book a full train | not measured | 36 of 40 bookings on another train 503 |

  With 30 connections joining, everything still worked. Payments and `/health` were never affected. Joining a line uses the same 4 connections as cancelling and reading, and takes turns, so it is the slowest work in the smallest place. No attack is
  needed: many people who join a line in the rush do the same.
- **Attack:** One client keeps 60 connections busy with joining a line that nobody else cares about. As long as it goes on, nobody can cancel a booking or see its status, on any train.
- **Suggested fix:** Give joining a line connections of its own. Tried in a throwaway copy with 2 of them: with 60 and with 300 connections joining, every read and cancellation got a 200, in 181 ms at most. Against floods of the same kind only a limit for each client
  helps, such as at most 5 waiting requests per address, for which the real address must be known first (SEC-015).
- **Re-tested:** 2026-12-30, seventeenth audit, on `33405fd`, partly fixed, so still open.
  - Joining has 2 connections of its own (`11713a9`). With 60 connections joining one line, every read, cancellation, payment, `/health` and booking on another train got its normal answer, in 3 runs. With 300, 4 runs answered 60 of 60 reads, and other runs refused 1 to 3 reads or cancellations.
    In one more run all 39 reads and all 39 cancellations got a 503, while another heavy test used the same database. So a busy database still shuts them out.
  - The other two floods still work. With 60 connections reading unknown ids, 32 of 40 reads and 35 of 40 cancellations got a 503. With 60 booking a full train, 34 of 40 bookings on another train did.
- **Re-tested:** 2026-12-30, nineteenth audit, on `9b7f190`, still open, but smaller. Joining still has its own pool: a 60- or 300-connection join flood left every read, cancellation and `/health` answered (slowest 380 ms at 300). Nearly all of that flood heard `queued` at the door, so it put no real load on the joining connections. A flood of 60 or 300 bookings on a full train no longer shuts out other work either, because those bookings now go through the waiting room and get 202 `queued` instead of filling the sales pool (all 40 reads and cancellations got their normal answer). The 40 bookings on the other train heard `queued` as well: they are no longer refused, but they wait (SEC-048). What remains: 60 connections reading unknown ids still gave 503 to 33 of 40 reads and 34 of 40 cancellations (39 of 40 each with 300 connections), because reading and cancelling share one 4-connection pool with no per-client limit. During the floods of reading, bookings and `/health` got their normal answer. Only a per-client limit (SEC-015, SEC-018) closes this last gap.

### SEC-043: a run with many cancelled bookings makes every search for a berth read the whole table

- **Severity:** Low today (Medium once deployed)
- **Status:** fixed
- **Location:** `src/bookings.ts` lines 112 to 123 (`tryToBook`), `migrations/0014-joining-with-one-list.sql`
- **Evidence:** The search for a free berth, and the same check when joining a line, make a list of the taken berths with `NOT IN` (0024), which no longer depends on when PostgreSQL last counted the table. That holds while the table is small or the statistics are stale: on a fresh table of 1.2 million rows, a search took 5 ms. But once the table is counted and one run has many rows, PostgreSQL misjudges how many are held, drops the index and reads the whole table. With one popular train that had about 600,000 cancelled bookings beside 5,000 held, and seven other full trains (1.2 million rows in all), one search took 220 to 270 ms, against 3 to 5 ms with only this train's 50,000 to 200,000 cancelled rows. Under load it is worse: eight connections with the sales limit of one second managed **zero** finished searches a second in the 1.2-million case (40 hit the limit), against about 300 a second once the table was trimmed. An extra statistic over run and status together did not help. Joining a line stayed fast throughout (6 ms), because it looks the taken berths up by run and berth id.
- **Attack:** A client books and cancels on one train all night (SEC-018), so that run fills with cancelled rows. After PostgreSQL counts the table by itself, every search for a berth on that train reads the whole table, and in the rush those searches time out, so nobody can hold a berth on it.
- **Not isolated:** The fast comparison had neither the seven other full trains nor most of the cancelled rows, so which of the two causes the slow plan is not known. What was measured is only this: 5 ms before `ANALYZE`, 222 to 270 ms after it, with the planner expecting 175,467 rows. The rows were
  inserted by the owner. That one client can get there by booking and cancelling alone is an assumption.
- **Suggested fix:** First find out which rows cause it. Then remove old cancelled and expired bookings (the job already wanted for SEC-018), so a run does not keep millions of dead rows. Consider a partial index, or splitting bookings by run, so the planner keeps to the index. The 16-second case in the note under 0024 needs `work_mem` far below the default; a client outside cannot set that, and `booking_app` can set it only for itself. The 16 seconds are not ruled out: 317 ms was measured with a small `work_mem` while the whole table was read anyway, and more rows, which could push the estimate past the limit in that note, were not tried.
- **Re-tested:** 2026-12-30, nineteenth audit, on `9b7f190`, fixed by migration 0016 (an index keyed on the run only for held and confirmed bookings). Cause now isolated, with the old `tryToBook` as a control on the very same rows. On 1.2 million rows once PostgreSQL had counted them (about 600,000 cancelled on the hot run, 5,000 held, seven other full trains): the old search took 110 ms and finished 0 searches a second on 8 connections at the 1 s limit (32 timed out); the new one 3.4 ms, about 237 a second. With the index freshly added to an already-counted table, as 0016 does, and not analyzed since: old 267 ms, new 3.3 ms. On 2.76 million rows: old 51 ms, new 6.9 ms. Removing the seven other trains but keeping the cancelled rows brought the old search back to 18 ms, so the slow plan needs both many dead rows on the run and other runs full; the index fixes it in every case (new search 3 to 11 ms throughout). The first join on a fresh connection was 9 to 10 ms counted, and 44 to 96 ms only on the 2.76-million table (the insert into a huge table, not the search).
- **Corrected:** 2027-01-02, twenty-fourth audit. The measurements above stay as they were taken, but they show less than the text says. On 2027-01-01, `npm run bench:search` did not find the slow search, not even with the program code from before the index (0024, and part 5 of [BENCHMARKS.md](BENCHMARKS.md)).
  - **Shown:** in my set-up of 2026-12-30, the search without the index was slow once PostgreSQL had counted the table, and with the index it was quick on the very same rows. In every run so far, here and in the benchmark, the search with the index stayed far below its limit of a second.
    PostgreSQL still expects about 177,000 taken parts without the index, instead of 5,184.
  - **Not shown:** that so many cancelled bookings always make the old search slow. "The slow plan needs both many dead rows on the run and other runs full" and "the index fixes it in every case" are true for the set-ups that I tried, and no more. In the nineteenth audit I measured times and did not look at the plan, so "reads the whole table" comes from the
    first measurement. That a client can cause it by booking and cancelling was an assumption from the start, and the benchmark, which cancels in that way, speaks against it.
  - **An idea, not a cause:** the two tables were filled in different ways. I inserted the cancelled bookings as cancelled, once each. The benchmark first holds them and then cancels them, as in real life, which leaves about 600,000 dead versions of rows, so its table is about half as large again. That makes reading the whole table dearer: 55,515 in the benchmark, against
    45,362 for the old index. By my own arithmetic it would be about 44,000 without the dead versions, which is just below the price of the index, and then PostgreSQL would read everything. 0024 noted 42,132 in December. It also fits that my old search became quicker again, 51 ms instead of 110, when I added 1.5 million cancelled bookings. Against it: the price of the old index may
    be another one too in a table that was filled in my way, and I never wrote it down.
  - **A cheap test, not done:** let `fill()` in `bench/search.ts` insert the bookings as cancelled, and print only the prices before `VACUUM`. That needs no timed rounds.
  - **Status:** it stays fixed. The index keeps the search away from the edge, whatever pushed it over.

### SEC-044: a setting that the server's database user gives itself outlives the intruder

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/migrate.ts`, where the setup sets the passwords of both users
- **Evidence:** Every PostgreSQL user may change its own stored settings. After `ALTER ROLE booking_app SET default_transaction_read_only = on`, the setup ran again without an error, a new server started and `/health` said ok, but every booking got a 500. With an empty `search_path`, the server did not
  start and named a missing migration as the reason. The same works for one database only (`IN DATABASE`). `ALTER ROLE booking_app RESET ALL`, in both forms, repaired it. `booking_app` could not do this to the worker's user. No promise is broken, because nothing is written at all.
- **Attack:** Somebody who once gets the server's database password stores such a setting and leaves. Changing the password and restarting everything does not help, and nothing says where to look.
- **Suggested fix:** Let the setup reset the stored settings of both users each time, for the role and for the role in this database.
- **Re-tested:** 2026-12-30, nineteenth audit, on `9b7f190`, fixed as reported. `src/migrate.ts` now runs `ALTER ROLE x RESET ALL` and `ALTER ROLE x IN DATABASE <db> RESET ALL` for both users on every setup. After `booking_app` stored `default_transaction_read_only = on`, or an empty `search_path` (for the role and for the role in this database), one more `src/setup.ts` (exit 0) cleared the settings, and the server then started and booked normally (201). A session that was open before the setup still works after it, and can store the same setting again: then a new server answered bookings with 503 until the next setup. So after a stolen password, close the open sessions of both users too.
  - What the setup leaves: a setting for another database such as `postgres` (harmless while the server uses only its own), an entry of default privileges (`booking_app` cannot create tables, so it has no effect), and large objects, which both users can create and which take disk space.
  - Corrected on 2026-12-31: an earlier version also named `GRANT SELECT ON bookings TO PUBLIC`, `PREPARE TRANSACTION` and an empty password. The grant changed nothing, the setup sets the password again, and `PREPARE TRANSACTION` was only tried outside a transaction, where PostgreSQL does nothing but warn.

### SEC-045: in a flood the server loses its database connections and cannot open new ones

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/db.ts`, `createPool`
- **Evidence:** With 800 connections joining a line, the server had only 1 database connection open, and 43 to 46 people got a place (3 runs). In a throwaway copy that opened all connections before listening and never closed idle ones, 18 stayed open and 310 to 332 people got a place (2 runs). With 300
  connections it happened in some runs only: 47 to 71 places instead of about 490. Probably opening a connection takes longer than its limit of 500 ms while Node is busy with requests. That is not proven.
- **Attack:** One client opens 800 connections and joins a line again and again. The server then does a small part of the work that its database could do, for everybody.
- **Suggested fix:** Open the connections before the server listens, and keep them (`idleTimeoutMillis: 0`). Give opening a connection a longer limit than waiting for a free one.
- **Re-tested:** 2026-12-30, nineteenth audit, on `9b7f190`, fixed by `ImpatientPool` and `keepOpen`. With 800 connections joining, and the door set to 100,000 a second, the server kept all 19 database connections open and gave 148 people a place. On `7189f7f`, with the same flood, it had 2 to 3 open and gave out 4 to 9 (2 runs). The numbers above come from a version without the waiting room, so they cannot be compared. When all connections were cut in the middle of the flood, one `/health` and one read got a 503, and two bookings a 500. Stressing the pool class directly (60 workers, random holders, a 150 ms wait, a 400 ms open): no connection was handed to two requests, the live `waiting` count never went negative, nothing leaked (idle returned to full afterwards), and nobody waited past about 166 ms. Cutting half the connections every 300 ms, a database restart under load, a database silent for 6 s (requests then failed fast with `Busy` in about 500 ms), and `keepOpen` reopening every pool within about 1.8 s after all connections were cut: all recovered. A server started with no database listened in under a second and served newcomers once the database came back.

### SEC-046: one ticket with a huge number shuts the booking door for ever

- **Severity:** Medium today (High once deployed, Critical if the example `QUEUE_SECRET` is kept)
- **Status:** fixed (the forged-ticket vector; see the note on the database write)
- **Location:** `src/waiting-room.ts` lines 60 to 61 (`this.#last = Math.max(this.#last, mine ?? 0)`) and 103 to 111 (`#read`), `migrations/0015-waiting-room.sql` (the `only_upwards` trigger), `compose.yaml` line 69
- **Evidence:** The number on a ticket is believed as soon as its signature fits, and it raises the last number given out, with no upper check but the 15 digits the regex allows. Against my own server I sent one ticket signed with the public `local-only-queue-secret` for the number 999,999,999,999,999. At once `given` jumped to that number and `reserved` just past it (`{ door: 109, given: 999999999999999, reserved: 1000000000000099 }`), and every newcomer heard `queued` with about 10^15 people ahead. The saved numbers only go up and survive a restart, even with a new secret (`given: 1000000000000100` after it). The same wedge is reachable by a `booking_app` database write (its only right on the table): after `UPDATE waiting_room SET given = 9007199254740991, reserved = 9007199254740991` and a restart, every newcomer got 503 `busy` for ever, because the door can never reach `reserved`, while `/health` still said ok. The only way out I found needs the owner (not `booking_app`): raising `door` to the last real number lets the waiting people straight through.
- **Attack:** Somebody who knows the queue secret, which is public in this repository, sends one booking request with a ticket for a number like 10^15. From then on every buyer is told they are 10^15 places back, a restart does not help because the numbers only rise, and only a hand change to the database by the owner can reopen the door.
- **Suggested fix:** Do not believe a number far above this server's own. A real second server (Gate 5) is only a bounded distance ahead, so cap the jump at, say, one reserve-worth above `reserved` rather than at `reserved` itself (a hard cap at `reserved` broke the cross-server test). Reject a ticket whose number is further ahead. Give the secret a real random value from outside the repository, with the example rejected (SEC-019, SEC-020). Write down how the owner reopens the door, since `booking_app` cannot.
- **Re-tested:** 2026-12-30, nineteenth audit, on `9b7f190`, the forged-ticket vector fixed by `304d69f`: a number above this server's own last one counts as no ticket. Against the real server, a ticket signed with the public secret for 900,000,000,000,000 counted as none: the asker got an ordinary new number, the saved numbers stayed small (`reserved` 100), and the next newcomer heard `queued` with 0 ahead. In the room's own clock, 10^15 is refused while numbers up to the last given out are believed, so a real ticket still works, and a renewed `busy` ticket keeps its place but still ends at the hour (3,600 s), not beyond. 0022 now documents, and I confirmed, the owner's way back for the other vector: `booking_app` writing the maximum number still wedges a running server into `busy` (it has `UPDATE` on the row, SEC-020), but stopping the server, resetting the three numbers as the owner, and starting with a fresh `QUEUE_SECRET` reopened the door at once, newcomers got in, and tickets signed with the old secret counted as none. That vector needs the database password and a hand repair, so it stays an operational risk, not an open code defect.

### SEC-047: the queued answer tells an outsider how long the line is

- **Severity:** Low (Low once deployed)
- **Status:** accepted
- **Location:** `src/waiting-room.ts` lines 113 to 116 (`#wait`), `src/routes/bookings.ts` lines 44 to 49 and 90
- **Evidence:** A `202` answer carries `ahead`, the number of people in front of the asker. The first person in a fresh line sees `ahead: 0`; after a short flood a newcomer saw `ahead: 34913`. So anyone who sends one booking request learns, to the person, how many are waiting for a berth at that moment, which tracks how many buyers are in the rush. No name or booking is exposed, and the ticket itself says nothing (only a number and a time).
- **Attack:** A competitor or scalper polls the booking endpoint once and reads `ahead` to measure how many people are chasing berths right now. They learn the size of the rush without booking anything.
- **Suggested fix:** Decide whether the queue length is meant to be public. If not, round `ahead` heavily or drop it and keep only `askAgainInSeconds`.
- **Re-tested:** 2026-12-30, nineteenth audit, on `9b7f190`: accepted as a deliberate choice. 0022 ("Known limits") states that `ahead` is public on purpose, so a buyer can see how long the wait is; it also tells anyone who sends one request how many are in line. The ticket carries only a number and a time, and no answer carries anyone else's name or booking, so nothing personal is exposed. Recorded as accepted with that reason.

### SEC-048: a few seconds of requests with new keys make everybody else wait for minutes

- **Severity:** Medium (High once deployed)
- **Status:** open (a known limit in 0022 until sign-in, Gate 6)
- **Location:** `src/waiting-room.ts`, `#answer`: every request without a ticket gets the next number
- **Evidence:** Measured on `7189f7f` on 2026-12-30, with a door of 100 a second. One client sent bookings with new keys for a train that does not exist, 8 s over 1 connection and 8 s over 20. The next person had 34,913 people ahead, which is about 6 minutes, and heard `queued`. After a restart of the
  server it was 40,011, because the numbers are saved. On the version without the room (`33405fd`), everybody was answered at once during the same kind of flood and after it. On `9b7f190`, one client got about 46,000 numbers in about 9 s. The versions after that were only read: numbers whose owner hears "sold out" are skipped now, but
  those of a client that never comes back are not.
- **Attack:** One client takes tens of thousands of numbers just before the sale and never uses them. Everybody who comes later, for any train, stands behind them.
- **Suggested fix:** Limit how many numbers one client can take (needs SEC-015 or sign-in, like SEC-018). Not tried: check that the train and date exist before giving out a number, and a line for each train run, so that at least other trains are not affected.
- **Re-tested:** 2026-12-31, twenty-second audit, on `793847b`, read, not tried: every request without a good ticket still gets the next number, also a second one with the same key. While the sales are busy the door goes at a tenth of its speed, so the same number of taken places then costs everybody up to ten times as long.
- **Since `d3d42f0`:** 2026-12-31, twenty-third audit, on `db4b8e4`, read, not tried. The pause for people in line grows with the line, and the server counts every number that nobody has left. So one client that takes 40,000 numbers, which took under ten seconds in an earlier test, also moves the pause of everybody far back from 15 to 45 s up to 20 to 60 s. Whoever is near the front still hears the time until
  their turn. This is small beside the wait itself, and it is over when the line is short again.
- **With a door of 80 (`e737a0c`):** 2027-01-02, twenty-fourth audit, on `34e241e`, read and calculated, not tried. Every number that a client takes and never uses costs the others a quarter more time: 46,000 of them are 9.6 minutes instead of 7.7, and ten times as long while the sales are busy. How fast a client can take them does not change.
  - A ticket lasts an hour, and in an hour the door passes 288,000 numbers instead of 360,000. Whoever stands further back loses the place before the turn comes, and starts again at the end. At the speed measured on `9b7f190`, one client would need about a minute for that many, and afterwards only a little more than 80 numbers a second to keep it so. While the sales
    are busy the door does 8 a second, and 28,800 numbers are enough, if it stays that slow for the hour.
  - The severity stays the same. The step of the pause from 45 to 60 s does not depend on the door.

### SEC-049: one client whose turn has come can keep the door shut for everybody

- **Severity:** Low (Medium once deployed). It was Medium (High once deployed) before `634469e` and `d0ee5a6`
- **Status:** open (fixed for one key; many keys can still slow the door down)
- **Location:** `src/waiting-room.ts`, `isBusy` in `openWaitingRoom()` and `#isOpen()`
- **Evidence:** Measured on `7189f7f` on 2026-12-30. One client repeated its own, already answered booking with one good ticket over 24 connections. In 90 s the door did not move once, and a newcomer who asked each second heard `queued` 90 times. They got in 107 ms after it stopped. With 16 connections the door still moved. The minute of a
  turn counts only seconds in which the door is open, so the turn did not end; with a clock of its own, it lasted almost the full hour. Without the room, the same 24 connections cost newcomers at most 52 ms. A related result: turns can be collected. 2,990 of them, gathered in about half a minute, were used at one moment; 509 were served and 2,481 heard `busy`,
  within 1.8 s. The code that stops the door is the same in `74f290c`, by reading.
- **Attack:** Somebody waits for one turn, and then repeats the same request without a pause. As long as they go on, up to an hour, nobody new can book on any train.
- **Suggested fix:** Not tried: let one key do only one thing at a time (the server knows the keys it is working on since `7386a53`), and let the door go on slowly instead of stopping altogether. A client with many keys needs the limit from SEC-018.
- **Re-tested:** 2026-12-31, twenty-second audit, on `793847b`, with a server of its own and a door of 100 a second. For 14 s, five newcomers a second asked for a berth on a quiet train, while one client repeated bookings that it already had:

  | The one client | Newcomers wait, median / longest | What they heard first |
  |---|---|---|
  | nothing | 11 ms / 51 ms | a berth |
  | 1 key, 24 connections (the case above) | 14 ms / 63 ms | a berth |
  | 24 keys, 1 connection each | 300 ms / 372 ms | `queued` once |
  | 60 keys, 1 connection each | 1.4 s / 5.7 s | `queued` once, then `busy`, 346 times in all |

  All 277 newcomers got their berth. So one key no longer slows anybody down, and the door is never shut. With only five newcomers a second, no line formed in front of the slow door. In a rush it would, and the wait could be ten times as long: that was read, not tried. A client with many keys needs the limit from SEC-018.
  Turns collected on purpose were not part of this audit.
- **Since `d3d42f0`:** 2026-12-31, twenty-third audit, on `db4b8e4`, read, not tried. A turn stays open for 90 open seconds instead of 60. So with a door of 100 a second, one client can have about 9,000 turns open at one moment instead of 6,000, and up to fifteen minutes to use them while the sales are busy. A turn that is renewed with `busy` still ends after an hour. The limits behind the door are the same as before.
  0022 has the measurement with 5,000 collected turns.
- **With a door of 80 (`e737a0c`):** 2027-01-02, twenty-fourth audit, on `34e241e`, read and calculated, not tried. A little better and a little worse. One client can have about 7,200 turns open at one moment instead of 9,000. But when it slows the door down, 8 newcomers a second get in instead of 10. How many keys it takes to slow the door down does not change, because
  that depends on the connections for sales.

### SEC-050: on a long train, the search for "sold out" takes longer than its limit, and then nobody hears it from memory

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/sold-out.ts`, `findSoldOut` and `MOST`; `src/db.ts`, the pool `memory` (limit of 1 s for a statement)
- **Evidence:** Measured with the search from `74f290c`, on a class of 576 berths, with nothing else to do in that database. The record 0023 expects about an eighth of a second for 200 journeys.

  | Train | Journeys | Median | Over the limit of 1 s |
  |---|---|---|---|
  | 10 stops, whole journeys sold | 200 | 82 ms | 0 of 9 |
  | 10 stops, every part sold by itself | 200 | 381 and 577 ms (two runs) | 0 of 9, slowest 845 ms |
  | 60 stops, every part sold by itself (33,984 bookings on one run) | 25 | 492 ms | 0 of 7 |
  | the same | 45 | 723 ms for those that finished | 4 of 7 |
  | the same | 100 and 200 | none finished | all |

  One statement searches for all watched journeys together. So if it is too slow, the answers for every journey lapse, also those of other trains. That this sends everybody back to the door was read in the code, not tried with a running server.
- **Attack:** No attack is needed: buyers who ask for many different journeys on a long, full train are enough. The database then works on the search for most of every second, and people wait in line again only to hear "sold out".
- **Suggested fix:** Not tried: search in small groups with a time budget for each round, beginning with the journeys asked for last. Then a slow train costs only its own answers. Or watch fewer journeys for each run.
- **Re-tested:** 2026-12-31, twenty-second audit, on `793847b`, fixed by `6753d21`. The cases of the table, 9 times each, on a laptop that was also doing other work: 200 journeys took 17 ms (10 stops, whole journeys), 37 ms (10 stops, every part by itself) and 24 ms (60 stops, every part by itself); the slowest was 62 ms. With
  60 stops and half of the parts sold at random it was 75 ms, slowest 148 ms. Far beyond a real train (100 stops, 3,000 berths in one class, 148,524 bookings) it was 407 ms, slowest 478 ms. Nothing reached the limit.
  - **One run that is too slow, beside three others:** its real statement was made to sleep past the limit. In 45 s, the others were answered from memory 97% of the time. They had one gap of 1.1 s, when the run was slow for the first time, and then gaps of 31 and 46 ms, one each time it was tried again. In a gap, their buyers go through the door. This is what 0023 says,
    except for the short gaps, which it does not mention.

### SEC-051: a payment that can never be stored in time leaves only a note in the log, not an error

- **Severity:** Low (Medium once deployed)
- **Status:** fixed
- **Location:** `src/errors.ts` line 24, `isTooSlow` in `src/db.ts`
- **Evidence:** Since `eaca42f`, a statement that PostgreSQL ends at its limit is answered with `busy`, on every route. The log line for it has level 30, the same as for ordinary crowding. With the bookings locked in a database of its own, a signed payment heard 503 twice, and the log held no error about it: only `too busy (a statement took longer than its limit)`. `/health` said ok.
  Before, it was an error of level 50. PostgreSQL uses the same code when somebody cancels a statement by hand.
- **Attack:** No attack is needed. If one statement is always too slow, because of a lost index or a lock that nobody releases, buyers have paid, their bookings run out, and nothing in the log looks like a failure.
- **Suggested fix:** Not tried: keep the answer `busy`, but write a warning or an error when a statement reaches its limit, at least for payments.
- **Re-tested:** 2026-12-31, twenty-third audit, on `db4b8e4`, fixed by `bb8d2de`. With the bookings locked, a signed payment heard 503 after 2.0 s, and the log had two lines about it: an error (`a payment could not be stored in time`) with the number of the payment, and a warning with the code 57014 and the route. The same payment, sent again afterwards, confirmed its booking. The lines held no booking id, key, name or secret.
  - By reading: the error needs a payment message with a good signature, so outsiders cannot cause it. Warnings replace the notes that were written before, one for each refusal, and the few connections with their time limits keep them rare. A payment that finds no free connection still leaves only a note, but then the payments that hold the connections leave errors.

## The plan of Gate 5, read before it is built

2027-01-02, twenty-fourth audit, on the records 0025 to 0028 at `34e241e`. These are no findings, because nothing of it exists. The severity says what each would be if it were built without the point: on this laptop, and once deployed. What is said about HAProxy and NATS comes from memory where the records do not say it, so it has to be checked in their
manuals first. The audit after each step tests these points.

### The one line (0025)

1. **No crowd after a pause (Medium, High).** The record moves the door by all the time since the last change. After a quiet night, a database that was away, or a clock that jumps ahead, that lets in everybody at once. Keep both limits of today: at most a second for each step, and a quiet time does not add up.
2. **An emptied ticket must never become a turn on another server (Medium, High).** The door passes an empty number for free. If another server still takes its ticket for good, a client can take numbers, hear "sold out", and use the tickets elsewhere: turns that the door never counted. The record names the mistake, but not that it gets around the speed of the door. So check it in the
   database when the turn is granted, or count an emptied number like any other until all servers know it.
3. **The row must not be held while a program thinks (Medium, Medium).** With lock, time and change in separate steps, a server that freezes in between keeps the row until PostgreSQL ends its transaction, after 5 s today, and nobody gets a number. Do it all in one call to a function in the database, or give this connection a much shorter limit.
4. **The parts of the door never add up to more than the whole (Medium, Medium).** An old and a new process of the same server can both be alive for two seconds. Use a fixed name for each server and not one for each start, and limit the sum in the database.
5. **A ticket never changes the row (Medium, High).** A number above the last one in the database counts as no ticket (SEC-046). Only the count of newcomers in a batch may raise the last number.
6. **Few rights for `booking_app` (Low, Medium).** Today it can write the highest number and shut the line for good (SEC-046, SEC-020). If a function of the owner makes the change, the server needs no right to write the table, and the function can limit each step. The new tables need the same care.
7. **A limit for newcomers who wait for a batch (Low, Medium).** Otherwise they fill the memory while the row is slow. Beyond the limit they hear `busy`. No number is told before its change is saved, and none from a change whose answer was lost.
8. **One line for each run:** then the run has to exist before it gets a line, or a client fills the table with invented ones. And the speed must not be shared equally between lines: one client could stand in a hundred quiet ones and take the door away from the popular train. It is worth it all the same, because SEC-048 then hits one train instead of all.
9. **SEC-048 gets worse with more servers,** because they give out numbers faster, and the door stays as slow. A limit in the balancer helps only where it sees real addresses (SEC-015).

### The balancer (0026, 0028)

10. **Its log must not hold booking ids or keys (Medium, High).** The usual log line of HAProxy has the whole path, and until sign-in an id in it is enough to cancel a booking (SEC-017). Write a log format without the path, and never catch `idempotency-key`, `queue-ticket` or `payment-signature`.
11. **Payments need a way of their own through the balancer (Medium, High).** 0028 says that payment messages are never refused. But a queue in front of a full server serves first come, first served, so a crowd that only hears `queued` keeps them out. Give them their own share of each server, or a higher place in the queue, and test it during a flood.
12. **Trust one address and no network with others in it (Medium, High).** Everything in a trusted network may choose its own address: the load tool, the simulated provider. The balancer replaces `X-Forwarded-For` and also removes `Forwarded`, and the servers have no port to the outside. The check of the host must go on using the header `Host` itself, and nothing that `trustProxy` changes.
13. **Whoever chooses the key chooses the server (Low, Medium).** Keys come from the client, so a flood can be aimed at one server. Limit the connections of each, and read bodies completely in the balancer, with a time limit, before a server gets the request. Otherwise a few slow senders fill one server.
14. **A sick server keeps its keys (Low, Medium).** If only one server has lost the database, it still says that it takes requests, and each repeat with the same key goes back to it. So it has to notice that the others are alive, for example from their notes in the shared table, and take itself out.
15. **404 also means "I do not know this path" (Low, Medium).** An older version or a wrong path looks like a server that shuts down, and if all three say it, nobody is served. Let the servers say something that only they say, and try an update from a version without the path. The path should not be open to the outside.
16. **The control of HAProxy** (statistics, draining by command) belongs in a file socket inside the container, never on a network port (Medium, High). The image is pinned with its digest and gets the same `few-freedoms` as ours, and a fixed limit of connections for the whole program.
17. **A new `QUEUE_SECRET` cannot come in by a rolling restart.** While the servers have different ones, everybody whose ticket meets the other secret loses their place. Accept the old one for an hour, or change it only without a line.

### Connections (0026)

18. **Keep room for the worker and the owner (Low, Medium).** No user has a limit of its own now (`rolconnlimit` is -1 for all), so the servers could take all 200, and then no hold ends and no refund goes out. Give `booking_app` a limit that leaves room for the worker, the setup and one more server during a restart.
19. **Three servers bring 24 sales at once to the same two cores, instead of 8.** The sign for "busy" is a queue for connections in one server, so the database may be full before any server slows its door. Measure it, or divide the 8.

### The broker (0027)

20. **Signatures end after five minutes (Medium, Medium).** `isSigned()` refuses older ones, and a message may wait in the broker for an hour. The receiver would refuse it every time it comes. Give these messages a purpose and an age of their own, and rely on the saved ids against repeats. Do not take the signature away, or whoever reaches the broker can write to passengers.
21. **NATS asks for no password unless it is told to (Medium, High).** One user who may only send and one who may only read, no port to the outside, also not the one for monitoring.
22. **It keeps names and booking ids on a disk (Low, High).** Set the longest age and the largest size. When it is full it has to refuse new messages, so that they wait in the outbox, and not drop old ones. A message that the receiver can never handle must end up somewhere after some tries, with an error in the log.

<!-- Format for each finding:

### SEC-001: short title

- **Severity:**
- **Status:**
- **Location:** file and line
- **Evidence:** the real request and response, or the code
- **Attack:** two plain sentences
- **Suggested fix:**
- **Re-tested:** date and result
-->
