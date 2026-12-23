# Security findings

Kept by the security-auditor subagent. An open Critical or High finding blocks the commit and the gate.
A finding is marked fixed only after it has been re-tested.

- **Severity:** Critical, High, Medium, Low
- **Status:** open, fixed, accepted

## Findings

First audit: 2026-12-23, end of the Gate 0 build. Severity is for the skeleton as it runs today, reachable only
from this laptop. Where a finding gets worse once the service is on the internet, the severity line says so.

### SEC-001: a slow client can hold a connection for 60 seconds, not 10

- **Severity:** Low (Medium once deployed)
- **Status:** open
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
- **Re-tested:** not yet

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
- **Re-tested:** not yet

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
- **Re-tested:** not yet

### SEC-004: container logs grow without limit

- **Severity:** Low (Medium once deployed)
- **Status:** open
- **Location:** `compose.yaml` lines 18 to 24 (the `db` service has the same gap)
- **Evidence:** The app container uses Docker's `json-file` log driver with an empty config, so there is no size limit.
  Each request writes two lines of about 195 bytes each, so a million requests is roughly 400 MB.
- **Attack:** An attacker sends cheap requests, even to addresses that do not exist, until the logs fill the disk.
  PostgreSQL shares that disk and stops accepting writes.
- **Suggested fix:** Add `logging: { driver: json-file, options: { max-size: 10m, max-file: "3" } }` to both services.
- **Re-tested:** not yet

### SEC-005: some rejected requests leave no trace in the logs

- **Severity:** Low
- **Status:** open
- **Location:** `src/app.ts` lines 11 to 33
- **Evidence:** `GET /%zz` answered `{"error":"Bad Request","code":"FST_ERR_BAD_URL","message":"'/%zz' is not a valid url
  component","statusCode":400}`, which is Fastify's own format and not ours. A 20 KB header (431) and slow requests (408)
  also skip our error handler. Searching the app's logs for these three errors found nothing. No internal details leak.
- **Attack:** An attacker probes with broken addresses, huge headers or slow requests. Nobody sees it in the logs, so the
  attack looks like unexplained slowness.
- **Suggested fix:** Set Fastify's `frameworkErrors` and `clientErrorHandler` so these answers use our format and are logged.
- **Re-tested:** not yet

### SEC-006: base images and CI actions are pinned to names that can be moved

- **Severity:** Low
- **Status:** open
- **Location:** `Dockerfile` line 1, `compose.yaml` line 3, `.github/workflows/ci.yml` lines 15 and 18
- **Evidence:** `actions/checkout@v7`, `actions/setup-node@v7` and both image tags can be pointed at different content by
  their publishers. The damage is limited today: the CI token can only read, is not left on disk, and there are no CI secrets.
- **Attack:** Someone who takes over a publisher's account moves the tag to a harmful version. The next build runs it,
  although nothing in this repository changed.
- **Suggested fix:** Pin the actions to a full commit SHA and the images to a `@sha256:` digest, with the version in a comment.
- **Re-tested:** not yet

### SEC-007: the app container has more freedom than it needs

- **Severity:** Low
- **Status:** open
- **Location:** `compose.yaml` lines 18 to 24
- **Evidence:** `docker inspect` shows a writable filesystem, no memory or process limit, no dropped capabilities and no
  `no-new-privileges`. The basics are good: it runs as user `node`, with no effective capabilities, and cannot write to `/app`.
- **Attack:** An attacker who gets code running in the server can save tools to `/tmp` and use up the machine's memory.
  That takes down the database next to it as well.
- **Suggested fix:** On `app`, set `read_only: true`, `cap_drop: [ALL]`, `security_opt: ["no-new-privileges:true"]`,
  `mem_limit` and `pids_limit`, then check that it still starts and shuts down cleanly.
- **Re-tested:** not yet

### SEC-008: the commit check can be missed, and does not read this file

- **Severity:** Low
- **Status:** open
- **Location:** `.claude/hooks/check-commit.mjs` lines 9 and 10
- **Evidence:** Running the hook's pattern on sample commands: it misses `git "commit" -m x`, `git \` followed by a new line
  and `commit`, `git -c alias.ci=commit ci`, `git merge --no-ff topic` and `git cherry-pick abc`. It also never looks for open
  High or Critical findings, so that rule in `AGENTS.md` relies on Claude remembering it.
- **Attack:** This is a mistake waiting to happen more than an attack: Claude merges or cherry-picks, and untested code
  lands on `main`. An open High finding could be committed over in the same way.
- **Suggested fix:** Treat the hook as a reminder and make CI the real gate, with a required check on `main`. Have the hook
  also refuse to commit when this file has an open High or Critical finding.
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
