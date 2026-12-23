# PLAN.md - Tatkal-style booking engine, built with Claude Code

The plan for the whole build: eight gates, from an empty folder to a system that is measured, attacked and deployed.

## 1. What we are building

A backend for the Tatkal rush: at opening time far more users than berths arrive at once.
A berth can be sold again for station segments that don't overlap. A user holds a berth,
pays through a simulated provider, and is confirmed; unpaid holds expire; cancellations
promote the waitlist. Node.js and PostgreSQL. A thin demo page is an optional Gate 6 decision.

Draft invariants (Claude confirms them with Akshay at Gate 0 and writes docs/SPEC.md):

- I1. No berth is sold twice for overlapping segments.
- I2. A hold either expires or converts to a booking, exactly once.
- I3. One payment confirms at most one booking; a retried request never books twice.
- I4. The waitlist is promoted first-in, first-out.
- I5. Every number in the README can be reproduced with one command.

All load is simulated on stated hardware, and the README must say so.

## 2. How we work

Akshay decides; Claude Code builds. At every gate the options are laid out with their costs and failure modes, Akshay chooses,
and the choice is recorded before any code is written. Safeguards are then removed on purpose, to watch the failure they prevent.

## 3. Files

| File | Purpose |
|---|---|
| `AGENTS.md` | Working agreement |
| `CLAUDE.md` | Imports AGENTS.md, plus Claude-only notes |
| `.claude/agents/*.md` | Subagents: docs-scout, adversary, reviewer, perf-analyst, security-auditor |
| `.claude/settings.json` | Hooks: lint and typecheck after edits, tests before commit |
| `docs/SPEC.md` | Invariants and target numbers, agreed with Akshay |
| `docs/STATE.md` | Current gate, what is done, what is next |
| `docs/MAP.md` | Living map: component diagram and one sequence diagram per flow, each box linked to its code |
| `docs/VERSIONS.md` | Pinned stack, each entry with its official doc link and the date checked |
| `docs/decisions/` | One record per decision, with Akshay's reasoning |
| `docs/SECURITY.md` | Findings ledger kept by security-auditor |
| `docs/BENCHMARKS.md` | Every measured number with hardware, commit and command |

## 4. Prompts

**Gate start**

```text
Start the gate named in docs/STATE.md, following PLAN.md and AGENTS.md.
First show me the map: what exists now and what this gate adds.
Then run the decision interview, one question at a time.
No edits until the decision records are written.
```

**Security check on demand**

```text
Use the security-auditor subagent to audit everything changed since the last commit
and the running local service. Then explain the top finding to me as an attack story.
```

**Gate exit**

```text
Run this gate's exit checks from PLAN.md and show me the evidence. Get reports from
reviewer and security-auditor. Update docs/STATE.md only if everything passes.
```

## 5. The gates

Security-auditor runs after every build step from Gate 1 onward.

### Gate 0: Ground rules
- **Decide:** TypeScript or plain JavaScript; the HTTP framework; raw SQL, a query builder or an ORM; the test runner; the hardware and target numbers.
- **Watch:** a health-check request traced through the skeleton; a hook rejecting a bad edit; one subagent run from start to report.
- **Exit when:** a fresh clone starts with one command, CI is green, every dependency in VERSIONS.md has a checked doc link.

### Gate 1: Model and allocation, one user
- **Decide:** how a berth's sold segments are stored; whether the app or the database enforces no-overlap; the id type.
- **Watch:** one booking traced from the request to the rows it wrote; a query plan before and after the index; break-it: remove the overlap rule and watch the property test find a double sale.
- **Exit when:** thousands of random book-and-cancel sequences give zero overlaps, every invariant maps to a named test.

### Gate 2: Races
- **Decide:** row locks, version checks with retry, constraint-and-retry, or serializable transactions; the retry policy; the idempotency-key design.
- **Watch:** break-it: remove the protection and see two buyers get one berth, with both transactions shown line by line; the same race against each of three strategies; a deliberate deadlock and its resolution; a retried request returning the same booking.
- **Exit when:** a million contended attempts per strategy give zero double-bookings, the comparison table is complete.

### Gate 3: Money path and crashes
- **Decide:** how holds expire; outbox or dual write for events; which job queue; how payment webhooks are deduplicated.
- **Watch:** a booking moving through its states live; break-it: kill the process between two writes and lose an event, then repeat with the outbox and recover it; duplicate and out-of-order webhooks; a random-kill chaos run.
- **Exit when:** the chaos run loses or duplicates no confirmation, the waitlist stays first-in, first-out under concurrent cancellations.

### Gate 4: The rush, on one machine
- **Decide:** admission control (virtual queue, rate limit or load shedding); what to cache and how stale it may be; worker threads or more processes; pool sizes; the load tool.
- **Watch:** break-it: the rush with no admission control and the latency collapse; flamegraphs before and after each optimisation; a cache stampede; the saturation curve being drawn.
- **Exit when:** 100,000 simulated users in the opening minute cause zero violations at the target latency, two optimisations show predicted against measured gain.

### Gate 5: Scale out and failure
- **Decide:** the message broker and what must stay ordered; the load balancer; timeouts and retries; what degrades first under overload.
- **Watch:** three instances sharing the rush with per-instance counts; one instance killed mid-rush; the broker delivering a duplicate and the consumer ignoring it; a rolling restart.
- **Exit when:** the kill test causes zero violations within the error and recovery targets, the scaling shortfall is explained with evidence.

### Gate 6: Operate and secure
- **Decide:** what to alert on; the auth scheme; the deploy target; threat-model priorities; whether to add a thin demo page.
- **Watch:** the dashboard during a rush; an injected fault raising an alert and the runbook resolving it; security-auditor's full audit, with each High finding shown as a real attack on the local service and then fixed; one request traced across every component.
- **Exit when:** the alert and runbook work, the service is live at a public URL, SECURITY.md has no open High or Critical finding, reviewer reproduces every README number from a fresh clone.

### Gate 7: Defend
- **No new features.** Claude writes the README (results, limits, simulated load, and that it was built with Claude Code and how) and a postmortem of real bugs.
- **Exit when:** a fresh reader can run everything from the README, and every decision record argues both sides.

## 6. Claude Code behaviours this plan relies on (checked 23 Dec 2026)

- Claude Code reads CLAUDE.md; when both files exist, AGENTS.md is read through the `@AGENTS.md` import.
- Subagents are markdown files in `.claude/agents/`.
- Subagents cannot use AskUserQuestion, so only the main conversation can ask Akshay to decide.
- Subagents start in the background by default; `background: true` keeps one there.
- `memory: project` gives a subagent a persistent folder under `.claude/agent-memory/`.
