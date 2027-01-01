# Map

Living map of the system: one component diagram, and one sequence diagram per flow.
The table under the diagram links each box to its code. Updated at the start of every gate.

**Gate 1:** one user at a time can book a berth for part of a journey, read the booking and cancel it.

**Gate 2** adds many buyers at the same moment: a buyer who loses a race gets another berth, a request that is sent twice books
once, and a benchmark compares five ways to handle the race.

**Gate 3** turns a booking into a hold that must be paid in time: holds with a price and a deadline,
payments that confirm them, a worker that ends overdue holds, pays refunds back and tells passengers, simulated programs outside, and a waitlist.

**Gate 4, being built,** is about 100,000 people in one minute. Built so far: sales, joining a waitlist, other requests of buyers, payments and `/health` have database connections of their own, and
whoever gets none in time hears a clear "busy" ([0024](decisions/0024-one-process-and-separate-pools.md)). In front of holds there is a waiting room: everybody gets a number, and the server
lets in a fixed number of people per second ([0022](decisions/0022-waiting-room.md)). Before that, a small memory tells people at once that their journey is sold out, but never that a berth is free
([0023](decisions/0023-what-is-cached.md)). Planned:

- **The measurements** with the waiting room and the memory, and from them the number of people let in per second. Those without it are done, and will be repeated at the end.

The load tool ([0021](decisions/0021-own-load-tool.md)) is built: [rush.ts](../bench/rush.ts) starts the service and the crowd in containers of their own, [people.ts](../bench/people.ts) plays the
people, [summary.ts](../bench/summary.ts) turns what they saw into numbers, [profile.ts](../bench/profile.ts) reads what the server's thread was doing, and [check.ts](../bench/check.ts) compares it with the database. [people.test.ts](../tests/people.test.ts) tries it against servers whose delays we know, and [rush-check.test.ts](../tests/rush-check.test.ts) plants violations.

**Gate 5, not built yet,** is about several servers, and about what happens when one of them dies in the middle of the rush. See [what Gate 5 adds](#what-gate-5-adds) at the end.

## Components

```mermaid
flowchart LR
  client[Client or CI] -->|hold, read, cancel,<br/>health| server[HTTP server<br/>Fastify, TypeScript]
  client -->|pays| provider[Payment provider<br/>simulated]
  provider -->|signed messages| server
  server -->|raw SQL through pg,<br/>as a user with few rights| db[(PostgreSQL 18<br/>in Docker)]
  worker[Worker<br/>ends holds, sends messages<br/>and refunds] -->|as another user<br/>with few rights| db
  worker -->|signed refunds| provider
  worker -->|signed messages| passengers[Messages to passengers<br/>simulated]
  setup[Setup step<br/>before every server start] -->|tables and a demo train,<br/>as the owner| db
```

| Box | Code |
|---|---|
| HTTP server | [server.ts](../src/server.ts) starts and stops it, with settings from [config.ts](../src/config.ts); [app.ts](../src/app.ts) assembles it |
| What a request and an answer may contain | [route-rules.ts](../src/route-rules.ts) |
| The names under which the server and the simulated provider answer | [allowed-hosts.ts](../src/allowed-hosts.ts) |
| Whether the tables are new enough for the server and the worker | [check-tables.ts](../src/check-tables.ts) |
| Error answers | [errors.ts](../src/errors.ts) |
| What the log may contain | [logging.ts](../src/logging.ts) |
| Booking rules and their SQL | [bookings.ts](../src/bookings.ts); the addresses are in [routes/bookings.ts](../src/routes/bookings.ts) |
| Copies of one request | [copies.ts](../src/copies.ts): those that are here at the same moment book once, together |
| "Sold out" from memory | [sold-out.ts](../src/sold-out.ts) remembers it for two seconds, and searches again by itself while people ask |
| Waiting room | [waiting-room.ts](../src/waiting-room.ts) counts, and lets people in; [0015-waiting-room.sql](../migrations/0015-waiting-room.sql) and [0017-open-seconds.sql](../migrations/0017-open-seconds.sql) keep the numbers over a restart |
| Payments | [payments.ts](../src/payments.ts) uses or refunds each one; [payment-signature.ts](../src/payment-signature.ts) checks who sent it, and signs what the worker sends; the address is in [routes/payments.ts](../src/routes/payments.ts) |
| Tables, and the rule that no berth is sold twice | [0001-trains-and-bookings.sql](../migrations/0001-trains-and-bookings.sql) |
| A cancelled booking stays cancelled (replaced in 0004, and today by the steps in 0005) | [0002-cancelled-stays-cancelled.sql](../migrations/0002-cancelled-stays-cancelled.sql) |
| The rule that one request makes at most one booking | [0003-one-booking-per-key.sql](../migrations/0003-one-booking-per-key.sql) |
| Prices and holds | [0004-holds.sql](../migrations/0004-holds.sql) |
| Payments, refunds and events | [0005-payments.sql](../migrations/0005-payments.sql), [0007-unreadable-payments.sql](../migrations/0007-unreadable-payments.sql) |
| The rules that a hold ends exactly once, and that a payment is never both used and refunded | The newest version of the steps is in [0016-taken-by-run.sql](../migrations/0016-taken-by-run.sql), the rule for refunds in [0013-find-by-id.sql](../migrations/0013-find-by-id.sql), and more rules in [0009-cancelling-pays-back.sql](../migrations/0009-cancelling-pays-back.sql): cancelling a paid booking writes its refund, and the worker can only let holds expire |
| Waitlist | [0010-waitlist.sql](../migrations/0010-waitlist.sql): the place in line. [0011-shorter-turns.sql](../migrations/0011-shorter-turns.sql): the turn, and who gets a freed berth. [0012-only-known-classes-in-line.sql](../migrations/0012-only-known-classes-in-line.sql). The newest version of who gets a freed berth is in [0013-find-by-id.sql](../migrations/0013-find-by-id.sql), and that of who may join the line in [0016-taken-by-run.sql](../migrations/0016-taken-by-run.sql) |
| The index for the taken berths of one run | [0016-taken-by-run.sql](../migrations/0016-taken-by-run.sql), used by the search and by the rule for joining the line |
| Worker | [worker.ts](../src/worker.ts) is the program, [jobs.ts](../src/jobs.ts) does the work, [repeat.ts](../src/repeat.ts) repeats it; its columns are in [0006-worker.sql](../migrations/0006-worker.sql), and its database user is in [0008-worker-user.sql](../migrations/0008-worker-user.sql) |
| Payment provider and messages to passengers, both simulated in one program | [outside.ts](../simulated/outside.ts); [start.ts](../simulated/start.ts) starts it with its settings |
| Benchmark of the races (not part of the server) | [race.ts](../bench/race.ts) runs it, [strategies.ts](../bench/strategies.ts) holds the five ways |
| Benchmark of the search with many cancelled bookings (not part of the server) | [search.ts](../bench/search.ts), in a database of its own |
| Chaos run (not part of the server) | [run.ts](../chaos/run.ts) starts everything, kills it and restarts it; [check.ts](../chaos/check.ts) holds the rules that the data must obey afterwards. Tests: [chaos-check.test.ts](../tests/chaos-check.test.ts) |
| Setup step | [setup.ts](../src/setup.ts), which uses [migrate.ts](../src/migrate.ts) to apply only the files that are new, and [demo-train.sql](../demo/demo-train.sql). At the end it runs `ANALYZE`, so that PostgreSQL knows how large the tables are. Whoever loads more trains must do that too |
| Connections to the database | [db.ts](../src/db.ts) |
| PostgreSQL, and how everything starts | [compose.yaml](../compose.yaml), [Dockerfile](../Dockerfile) |
| The port of the database on this machine | `DB_PORT` in an optional `.env`, read by compose.yaml and by [database-server.ts](../tests/database-server.ts) |
| CI | [ci.yml](../.github/workflows/ci.yml) |

## Tables

```mermaid
erDiagram
  trains ||--|{ stops : "calls at"
  trains ||--o{ runs : "one per day"
  trains ||--|{ berths : has
  fares ||--o{ berths : "set the price of"
  fares ||--o{ bookings : "set the price of"
  bookings |o--o{ payments : "is paid by one of"
  payments ||--o| outbox : "may need a refund"
  runs ||--o{ bookings : "is booked by"
  berths |o--o{ bookings : "is sold in"
```

A booking holds a run, a class, a berth and a range of segments. While it waits for a berth, it has a place in line instead. Stops are numbered from 0, so a journey from stop 0 to stop 2 is
`[0,2)`. For one run and one berth, the ranges of holds and confirmed bookings can never overlap.

The price is the fare of the train and class, times the number of parts between two stops.

### The life of a booking

```mermaid
stateDiagram-v2
  [*] --> held : a berth is free
  [*] --> waiting : sold out, and the buyer wants to wait
  waiting --> held : a berth is freed (30 minutes to pay)
  waiting --> cancelled
  held --> confirmed : paid before the deadline
  held --> expired : after the deadline
  held --> cancelled : before the deadline
  confirmed --> cancelled
```

A trigger in the database refuses every other step, whichever program asks, and the database's clock decides what is in time. Two steps
from the same hold wait for each other, so only one of them can happen (I2). Bookings from before Gate 3 count as confirmed.

## Flows

### Hold a berth

Code: [bookings.ts](../src/bookings.ts). Tests: [bookings.test.ts](../tests/bookings.test.ts), [holds.test.ts](../tests/holds.test.ts), [repeats.test.ts](../tests/repeats.test.ts),
[invariants.test.ts](../tests/invariants.test.ts) and [races.test.ts](../tests/adversarial/races.test.ts).

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  participant D as PostgreSQL
  C->>S: POST /bookings (Idempotency-Key; train, date, class, from, to, name)
  Note over S: the key is missing or a field is wrong: 400 bad_request<br/>not their turn yet: 202 queued (see the next flow)
  Note over S: a copy of this request is being booked already: wait for it, and give the same answer
  S->>D: find the run and the two stops
  D-->>S: run and stop numbers
  Note over S: no such run: 404 no_such_train<br/>wrong stations or direction: 400 no_such_journey
  loop until there is an answer, for up to 1 second
    S->>D: look for this key, find a free berth, and hold it
    alt the key already has a booking
      D-->>S: that booking
      S-->>C: 201 with the same booking (422 key_reused if it was for something else)
    else no berth is free for the whole journey
      D-->>S: no berth
      S-->>C: 409 sold_out (or 201 waiting, if the request says "waitlist": true)
    else another buyer, or a copy of this request, was faster
      D-->>S: a berth, but no booking (no_berth_sold_twice or one_booking_per_key)
      Note over S: look again, and take a random free berth
    else
      D-->>S: the hold
      S-->>C: 201 held, with coach, berth, price and deadline
    end
  end
  Note over S: 1 second is over: 409 just_sold
```

After the deadline, a hold stays `held` until the worker has ended it, because a payment that came in time may still be on its way to the disk. Only then
is it `expired`, and its berth free. Cancelling frees the berth at once. Cancelling again, or too late, changes nothing.

### Wait for your turn in the rush

Code: [sold-out.ts](../src/sold-out.ts) comes first: whoever wants a journey that was sold out a moment ago hears it at once, takes no number, and gives up the one they have. Tests: [sold-out.test.ts](../tests/sold-out.test.ts).
Everybody else comes to [waiting-room.ts](../src/waiting-room.ts), in front of the flow above. Tests: [waiting-room.test.ts](../tests/waiting-room.test.ts) with a clock of its own, and
[queue.test.ts](../tests/queue.test.ts), [adversarial/waiting-room.test.ts](../tests/adversarial/waiting-room.test.ts) and [adversarial/renewed-turn.test.ts](../tests/adversarial/renewed-turn.test.ts) through the server.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  participant D as PostgreSQL
  Note over S,D: once a second: save how far the door is, which numbers may be<br/>given out until the next save, and how long the door has been open
  C->>S: POST /bookings (Idempotency-Key)
  alt nobody is waiting, and the door is open
    Note over S: go on at once: look for a berth
  else
    S-->>C: 202 queued (how many are ahead, when to ask again, a signed ticket with the number)
    loop until it is their turn
      C->>S: the same request, with the ticket in the header queue-ticket
      S-->>C: 202 queued, with the same ticket
    end
    Note over S: the door has reached the number: look for a berth
  end
  Note over S,C: every answer from here on, also 503 and 500,<br/>has the ticket in the header queue-ticket
  Note over S: the saved numbers are not read yet: 503 busy
```

The door goes on at a tenth of its speed while too many of those let in still wait for a database connection, and stops while the numbers cannot be saved. A turn stays open for a minute and a half, and
`busy` starts that time anew, with a ticket that stands for a renewed turn and no longer for a number. A ticket that is wrong, too old, for another key or with a number that was never given out counts as none, and leads to a new number at the end.

### Wait in line for a berth

Code: [0010-waitlist.sql](../migrations/0010-waitlist.sql), [0011-shorter-turns.sql](../migrations/0011-shorter-turns.sql), [0016-taken-by-run.sql](../migrations/0016-taken-by-run.sql) and [bookings.ts](../src/bookings.ts). Tests: [waitlist.test.ts](../tests/waitlist.test.ts) and
[adversarial/waitlist.test.ts](../tests/adversarial/waitlist.test.ts).

```mermaid
sequenceDiagram
  participant C as Server or worker
  participant D as PostgreSQL
  Note over C,D: joining, when the train is sold out
  C->>D: save a booking that waits
  D->>D: wait for the turn of this train, day and class, then look for a free berth
  alt a berth has become free in the meantime
    D-->>C: nothing saved, so the server books it
  else
    D-->>C: waiting, with the next number in line
  end
  Note over C,D: freeing: a booking is cancelled, or a hold expires
  C->>D: change the status
  loop for each freed berth, until it fits nobody in line
    D->>D: in the same turn: the lowest number whose whole journey fits gets a hold of 30 minutes, and a message is written
  end
  D-->>C: done, all in one transaction
```

Nobody outside the transaction ever sees the freed berth as free, so a new buyer cannot take it from the line. What this means for journeys of different
length is provisional ([0020](decisions/0020-waitlist-first-who-fits.md)).

### Pay for a hold

Code: [routes/payments.ts](../src/routes/payments.ts) and [payments.ts](../src/payments.ts). Tests: [payments.test.ts](../tests/payments.test.ts).

```mermaid
sequenceDiagram
  participant P as Payment provider
  participant S as Server
  participant D as PostgreSQL
  P->>S: POST /payments/messages (payment-signature; type, payment, booking, amount)
  Note over S: signature missing, wrong or over 5 minutes old: 401, before the message is read
  Note over S: its number or amount is unreadable: 400, and an error in our log
  Note over S: "payment failed" changes nothing: 200
  S->>D: store the payment, and use it or write down a refund (one statement)
  alt this payment is already stored
    D-->>S: nothing new
  else held, before the deadline, and the right amount
    D-->>S: confirmed, and an event for the passenger
  else too late, cancelled, already paid, a wrong amount, or an unknown or unreadable booking
    D-->>S: a refund to be paid back
  end
  S-->>P: 200 received
```

The provider repeats a message until it gets 200. All three writes are in one statement, so a crash leaves either all of them or
none, and a repeat finds out which. Cancelling a paid booking writes down its refund and a message in the same way.

### End holds, send messages and refunds

Code: [worker.ts](../src/worker.ts) and [jobs.ts](../src/jobs.ts). Tests: [worker.test.ts](../tests/worker.test.ts).

```mermaid
sequenceDiagram
  participant W as Worker
  participant D as PostgreSQL
  participant O as Payment provider or messages to passengers
  loop every second
    W->>D: end the holds that are over, up to 100 at once, of any trains
    Note over W: if that fails, one class of one train at a time, until the one that fails is found
    Note over W: that class rests, first for 1 second and at most for 1 minute, and then gets smaller steps,<br/>in rounds of its own between those of the others
  end
  loop in 4 lanes for refunds and 4 for messages, until nothing is due, then again every second
    W->>D: take one job that is due, and move its next try into the future
    D-->>W: the job
    W->>O: the message or refund, signed, with the job's id
    alt the answer repeats the id within 5 seconds
      O-->>W: 200 (the id)
      W->>D: done
    else anything else
      Note over W: log it. The job comes back by itself: after 10 seconds, then 20, up to 5 minutes
    end
  end
```

A worker that dies between sending and noting leaves the job as it is, so it is sent again with the same id (at least once, 0018). Several
workers pass by each other's rows, so they never take the same job at the same moment. Refunds and messages have lanes of their own, so a payment provider
that does not answer holds up no messages.

### Health check

Code: [health.ts](../src/routes/health.ts). Tests: [health.test.ts](../tests/health.test.ts).

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  participant D as PostgreSQL
  C->>S: GET /health
  S->>D: a trivial query
  alt the database answers
    D-->>S: answer
    S-->>C: 200 ok
  else it does not
    S-->>C: 503 unavailable, with no internal details
  end
```

## What Gate 5 adds

Only a plan so far: the records are provisional, and there is no code. Dashed boxes are new, the others exist.

```mermaid
flowchart LR
  client[Client] --> balancer[Load balancer<br/>HAProxy]
  provider[Payment provider<br/>simulated] -->|signed messages| balancer
  balancer -->|bookings by their key,<br/>the rest in turn| server1[Server 1]
  balancer --> server2[Server 2]
  balancer --> server3[Server 3]
  server1 & server2 & server3 -->|sales, and the numbers<br/>of the one line| db[(PostgreSQL)]
  worker[Worker] --> db
  worker -->|refunds| provider
  worker -->|messages| broker[Message broker<br/>NATS]
  broker --> passengers[Messages to passengers<br/>simulated]
  classDef new stroke-dasharray: 5 5
  class balancer,server2,server3,broker new
```

| Part | Today | With Gate 5 | Record |
|---|---|---|---|
| Servers | One. If it dies, nobody can buy until it is back | Three, which can be replaced one after the other | [0026](decisions/0026-a-load-balancer-in-front.md) |
| The address for clients | The server itself, on port 3000 | The load balancer. The servers have no port to the outside any more | [0026](decisions/0026-a-load-balancer-in-front.md) |
| The waiting room | In the memory of the server, saved once a second | One row in PostgreSQL for all servers. Each one answers "queued" from its copy | [0025](decisions/0025-one-line-for-several-servers.md) |
| "Sold out" from memory | One memory | One for each server, and each learns it for itself. Copies of one request reach the same server, unless the set of servers has just changed | [0026](decisions/0026-a-load-balancer-in-front.md), [0028](decisions/0028-what-is-given-up-first.md) |
| "Do you still take new requests?" | Does not exist: `/health` asks about the database | A question of its own for the balancer | [0026](decisions/0026-a-load-balancer-in-front.md) |
| Messages to passengers | From the outbox straight to the receiver | From the outbox through the broker. The receiver ignores what it knows | [0027](decisions/0027-messages-through-a-broker.md) |
| Refunds | From the outbox straight to the provider | The same | [0027](decisions/0027-messages-through-a-broker.md) |
| Limits for waiting | Spread over the code and compose.yaml | Written down together, each one shorter than the one around it, and a fixed order in which work is given up | [0028](decisions/0028-what-is-given-up-first.md) |

What stays as it is: the rules in the database that protect I1 to I6, the worker (several of them already get along), and the tables of bookings, payments and events.

Then come three demos: one of three servers is killed in the busiest second, all three are replaced one after the other while people buy, and one message arrives twice. And one measurement: one, two and three servers under the same rush.
