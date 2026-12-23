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
- **Status:** open
- **Location:** `compose.yaml` lines 5 and 22
- **Evidence:** `select rolsuper from pg_roles where rolname = current_user` as the app's user `booking` returns `t`.
  The PostgreSQL image makes `POSTGRES_USER` a superuser, and `DATABASE_URL` uses that same user.
- **Attack:** If a later gate has one SQL injection bug, the attacker does not just read bookings. As a superuser they can
  drop every table, turn off protections such as row-level security, and run programs inside the database container.
- **Suggested fix:** When the first migration arrives in Gate 1, use two users: an owner that runs migrations, and an app user
  that can only read and write the tables it needs.
- **Re-tested:** 2026-12-23, still open, planned for Gate 1. The same query still returns `t`.

### SEC-003: anyone can make the server query the database, without limit, through /health

- **Severity:** Low (Medium once deployed)
- **Status:** open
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
  - CI is named as the real gate, but the GitHub repository is still empty and has no rule that requires CI to pass on `main`.
  - `onFailure: block` is a documented setting, but needs Claude Code 2.1.295 or later. Older versions were not tested.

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
- **Status:** open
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

### SEC-013: a request still running 5 seconds into a shutdown loses its answer, but its work goes on

- **Severity:** Low (Medium once there are bookings and payments)
- **Status:** open
- **Location:** `src/app.ts` line 50
- **Evidence:** In a throwaway app, a 6.5 s request was running when the app closed. Its client was cut off after 5.2 s with
  no answer, and the pool (a stand-in for the real one) was closed. The handler kept running and finished 1.3 s later. The deadline itself is right,
  because Docker would kill the server soon after. The only route today is limited to about 2 s by the database limits.
- **Attack:** During a restart, a slow booking or payment is cut off halfway. The user sees an error and tries again, and may
  pay twice or hold two berths.
- **Suggested fix:** Keep every route's total time under 5 s. When bookings arrive, make repeating a request safe with an
  idempotency key, and do each change in one transaction.
- **Re-tested:** not yet

### SEC-014: an answer sent as text skips the check for undeclared fields

- **Severity:** Low (High if a later route returns passenger data this way)
- **Status:** open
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
- **Re-tested:** not yet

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
- **Re-tested:** not yet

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
