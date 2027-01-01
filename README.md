# Tatkal booking engine

A backend for the Tatkal rush, when far more people than berths arrive at the same moment.
Built with Node.js, TypeScript and PostgreSQL.

**Status: Gate 4 of 7, being built.** Buyers can hold a berth for part of a journey at the same moment, repeat a request safely, read the
booking and cancel it. A payment confirms the hold. A second program, the worker, frees berths that nobody paid for, pays refunds back and
tells passengers. When a train is sold out, buyers can wait in line for a berth. When too many people come at once, a waiting room lets them in one after the other. The payment provider and the messages are simulated, and no real money
moves. Sign-in comes later. **Do not
deploy it yet:** the passwords in `compose.yaml` are public, and anybody can hold as many berths as they like. All load is
simulated, on one laptop that also runs the server and the database. What was measured is [below](#what-was-measured).

## Start it

You need [Docker](https://docs.docker.com/get-started/get-docker/) with Compose, and free ports 3000, 4000 and 5432. Tested with
Docker 29 and Compose 5.8. Docker older than version 25 will not work.

```sh
git clone https://github.com/Akshayg005/tatkal-booking-engine.git
cd tatkal-booking-engine
docker compose up --build --wait --detach
```

If port 5432 is taken, or Docker says "ports are not available", create a file named `.env` next to `compose.yaml` with the line
`DB_PORT=25432`, or another free port. Then run the last command again. On Windows, a port can also be reserved by the system, and which ones may change with every restart:
`netsh interface ipv4 show excludedportrange protocol=tcp` lists them. So if `npm test` cannot reach the database one day, choose a port outside these ranges.

This starts PostgreSQL, creates the tables and a demo train, then starts the server, the worker and the simulated programs outside. Check it:

```sh
curl http://127.0.0.1:3000/health
```

It answers `{"status":"ok","database":"up"}` only if the database has just answered a query.

## Book a berth

Demo train 99001 runs from NDLS through CNB and PRYJ to DDU on 2030-01-01, with sleeper (`SL`) and AC 3-tier (`3A`) berths.

```sh
curl http://127.0.0.1:3000/bookings -H "content-type: application/json" \
  -H "idempotency-key: 0b4f9c1e-6a53-4f0e-9d1c-2f1f5f0c7a01" \
  -d '{"train":"99001","date":"2030-01-01","class":"SL","from":"NDLS","to":"PRYJ","passengerName":"Asha"}'
```

The answer holds the coach, the berth, the price in paise and an `id`. On a fresh start, the berth is S1-1. Its status is `held`: the
berth is Asha's until `holdExpiresAt`, five minutes later. Only a signed message from the payment provider confirms it. Pay the
simulated provider, with the `id` and the `farePaise` from the answer:

```sh
curl http://127.0.0.1:4000/pay -H "content-type: application/json" -d '{"bookingId":"<id>","amountPaise":30000}'
```

A moment later, the booking is `confirmed`, and the message to Asha is in the simulated inbox at <http://127.0.0.1:4000/passenger-messages>. If you
don't pay in time, the worker ends the hold, and the berth is free again. A payment that comes too late or has the wrong amount is paid back: see
<http://127.0.0.1:4000/refunds>. To try that, add `"fails":true`, `"copies":3` or `"afterSeconds":310` to the order.

The `idempotency-key` is a random UUID that the client makes for each booking it wants, and keeps secret. The keys on this page are
only examples. Send exactly the same request again: you get the same booking, not a second one. If you don't know whether
it worked, repeat it with the same key: after an error of ours (5xx), or no answer at all, the berth may have been sold, and
even after "sold out" or "just sold", an earlier copy of the request may still be on its way.
Once the booking has ended (`expired` or `cancelled`), its key keeps giving that ended booking, so a new attempt needs a new key.

A booking that is still `held` although `holdExpiresAt` has passed is not decided yet: a payment may have arrived just in time. Ask again a
second later, and don't book anew until it says `expired`.

Now book the rest of the journey, from PRYJ to DDU, for someone else:

```sh
curl http://127.0.0.1:3000/bookings -H "content-type: application/json" \
  -H "idempotency-key: 7c9e6679-7425-40de-944b-e07fc1f90ae7" \
  -d '{"train":"99001","date":"2030-01-01","class":"SL","from":"PRYJ","to":"DDU","passengerName":"Ravi"}'
```

Ravi gets S1-1 as well, because Asha has got off by then. Two passengers whose journeys overlap can never get the same berth.

Use an id to read or cancel a booking:

```sh
curl http://127.0.0.1:3000/bookings/<id>
curl -X POST http://127.0.0.1:3000/bookings/<id>/cancel
```

If too much is going on at the same moment, the answer is `503 busy`. Send the same request again after a second, with the same key.

## When many people come at once

The server lets in 80 booking requests a second. If more people come, they wait in a waiting room. The answer is then `202`, and nothing is booked yet:

```json
{"status":"queued","ahead":412,"askAgainInSeconds":6,"ticket":"<ticket>"}
```

Wait for `askAgainInSeconds`, then send the same request again, with the same `idempotency-key` and with the ticket in the header `queue-ticket`:

```sh
curl http://127.0.0.1:3000/bookings -H "content-type: application/json" \
  -H "idempotency-key: 0b4f9c1e-6a53-4f0e-9d1c-2f1f5f0c7a01" -H "queue-ticket: <ticket>" \
  -d '{"train":"99001","date":"2030-01-01","class":"SL","from":"NDLS","to":"PRYJ","passengerName":"Asha"}'
```

Do so until the answer is no longer `queued`. Asking more often does not help, because the people who came first go first. When it is your turn, you have a minute and a half to
ask. The ticket works only with its own key. Every later answer has it as well, in the header `queue-ticket`. Send the newest one whenever you repeat a request, also after `busy` or no answer. Without
it, or when its time is over, you get a new place at the end of the line, but never a second booking. Reading, paying and cancelling need no ticket.

This line is only for asking. The waitlist below is the one for a berth.

## When the train is sold out

The answer is then `409 sold_out`. In a rush, the server remembers this for up to two seconds, so a berth that has just become free is found a moment later. Whoever hears it while standing in the waiting room gives up
their place there, and the ticket no longer counts. To wait for a berth, add `"waitlist": true` to the request. If a berth is free after all, you get it at once. If not, the
answer has the status `waiting` and no coach or berth. As soon as a booking on this train is cancelled or runs out, its berth goes to the first in line
whose whole journey fits. That person gets a message, and has 30 minutes to pay. Whoever cancels while they wait leaves the line.

## What was measured

All of this ran on **one laptop, which played the crowd and ran the server and the database at the same time.** The load is simulated. Your numbers will differ. [docs/BENCHMARKS.md](docs/BENCHMARKS.md) has every run, also those that do not count, and why.

**The rush.** 100,000 people want one of 576 berths within a minute, and 30 of 100 would also take a place on the waitlist. Three runs, in which the load tool kept up (seeds 2, 3 and 4):

| | Measured |
|---|---|
| Whoever was let in had their answer, in 99 of 100 cases, within | 0.40, 0.46 and 0.51 seconds. The target is 0.5, so it was kept in two of three runs |
| Before that, they stood in line for | about 3 and a half minutes (half of them), or up to about 6 (99 of 100) |
| The last of the 100,000 had their final answer after | about 7 minutes |
| Berths sold twice, payments lost, people passed over in line | none |

```sh
npm run rush -- --door 80 --waiting 30 --elsewhere 1 --patience 900 --seed 2
```

**How much it can take.** With no line in front, and people who come evenly, 99 of 100 were answered within half a second up to 400 people a second. At 500, the database was full, and many heard "busy". This command measures the 400:

```sh
npm run rush -- --people 24000 --seconds 60 --steady --door 100000 --waiting 30
```

## Stop it

Stop everything with `docker compose down`. Until then, Docker starts every program again that crashes. Add `--volumes` to delete the bookings as well.

## Work on it

You also need [Node.js](https://nodejs.org/en/download) 24.24 or a later 24.x version.

| Command | What it does |
|---|---|
| `npm ci` | Installs the exact pinned packages |
| `npm test` | Starts the database if needed, then runs the tests in separate databases. The database keeps running afterwards |
| `npm run test:invariants -- 5000` | Tries 5,000 random sequences of holds, payments, expiries and cancellations, and looks for a berth sold twice |
| `node tests/smoke.ts` | Follows one booking through the running service, from the hold to the refund |
| `npm run rush` | Plays 100,000 people who want a berth on one train in the same minute, and prints how long they waited, second by second. Runs in containers of its own. `-- --short` does the same for 20 seconds |
| `npm run bench` | Compares five ways to handle buyers who race for the same berths. Takes about 6 minutes |
| `npm run bench:search` | Measures the search for a berth on a train with 600,000 cancelled bookings. Takes about 6 minutes, in a database container of its own that is removed afterwards |
| `npm run chaos` | Kills servers, workers and PostgreSQL again and again while simulated buyers hold, pay, cancel and wait in line, then checks that nothing was lost or done twice. Takes about a minute and a half, in a database container of its own that is removed afterwards |
| `npm run lint` | Looks for common mistakes, such as a forgotten `await` |
| `npm run typecheck` | Checks the types |

## Find your way around

- [docs/MAP.md](docs/MAP.md): how the parts connect, with links to the code
- [docs/SPEC.md](docs/SPEC.md): what the system promises, and its target numbers
- [docs/decisions/](docs/decisions/README.md): why it is built this way
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md): what was measured, and how to measure it again
- [PLAN.md](PLAN.md): the gates, from this skeleton to the full system
