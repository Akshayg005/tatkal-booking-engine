# 0024: One server process, and database connections of their own for each kind of work

- **Date:** 2026-12-29
- **Gate:** 4
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

Node runs our code on one thread. Do we need more threads or processes for the rush? And how many database connections, shared by whom?

## Options for the server

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| One process | None | The one thread is full before the database is | How busy the thread is (event loop utilisation) and how late it is |
| Worker threads | Data is copied between threads | They help with long calculations. We have none: a request spends nearly all of its time waiting for the database, and that needs no thread | Time spent on calculations per request |
| Several processes on one port | Each has its own connections, memory and waiting room | The numbers of the waiting rooms and what they remember differ | Requests per second with 1, 2 and 4 |

## Options for the connections

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| One pool for everything, as so far | None | Buyers take all connections. Then payments are refused, and `/health` says that the database is down although it is only busy (SEC-003) | Payment messages refused in the rush |
| A pool for each kind of work | More connections in total, some of them idle | A pool that is too small makes its own work wait | Time spent waiting for a connection, for each pool |
| A much larger pool | Memory in PostgreSQL | With 2 processor cores, more connections do not do more work at once. They get in each other's way, and each one gets slower | Bookings per second with 4, 8, 16 and 32 |

## Decision

**One process,** until a profile shows that its thread is the limit. Gate 5 adds more servers anyway, and then the waiting room has to be shared.

**A pool for each kind of work,** so that none can starve the others:

| Pool | Connections | Used for |
|---|---|---|
| Sales | 8 | Finding and holding a berth |
| Joining | 2 | Joining the waitlist |
| Buyers | 4 | Reading and cancelling |
| Payments | 3 | Payment messages |
| Health | 1 | `/health`, which shares one question between everybody who asks at the same moment |

That is at most 18 connections for one server. PostgreSQL allows 100, and the worker has a pool of its own. These sizes are starting points, and the measurements decide.

- **Joining a line waits for its turn** (0020), so it is the slowest work of all. At first it shared the four connections of the buyers. Then 60 people who joined one line were enough to
  refuse every reading and every cancellation, on any train (SEC-042). More than two connections would not help those who join the same line, because only one of them can have the turn.
- **A sale waits at most 0.2 seconds for another one** (`lock_timeout`), and then tries a random berth, as after a lost race (0014). Today, one sale that is stuck holds
  up everybody who wants the same berth, until they get an error after 2 seconds. Only the sales pool has this limit: whoever cancels or joins the waitlist has to wait for their turn.
  A copy of a request that is still being saved waits for the original in the same way. It goes on trying for a second, and then gets the same booking or `just_sold`, which
  says to send it again with the same key.
- **No step starts that could not end in time.** Each step has its own limits, but several long steps in a row could pass the 5 seconds after which a shutdown cuts a request off (SEC-013).
  So before each step the server adds the longest time it can take. If that is too much, the answer is `busy`.
- **When too many are already waiting for a connection,** the answer is `503` with `busy` at once, instead of an error 500 after 2 seconds.

## Akshay's reasoning

Not given yet.

## What would change my mind

The server's thread is more than 80% busy while the database still has time to spare. Then it takes several processes. Or one pool often stands idle while
another one has people waiting.
