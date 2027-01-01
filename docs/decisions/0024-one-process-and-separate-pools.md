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
| Memory | 3 | Keeping "sold out" fresh, and looking for the key of whoever is about to hear it (0023) |
| Queue | 1 | Saving the numbers of the waiting room (0022) |

That is at most 22 connections for one server. PostgreSQL allows 100, and the worker has a pool of its own. These sizes are starting points, and the measurements decide.

- **Joining a line waits for its turn** (0020), so it is the slowest work of all. At first it shared the four connections of the buyers. Then 60 people who joined one line were enough to
  refuse every reading and every cancellation, on any train (SEC-042). More than two connections would not help those who join the same line, because only one of them can have the turn.
- **A sale waits at most 0.2 seconds for another one** (`lock_timeout`), and then tries a random berth, as after a lost race (0014). Today, one sale that is stuck holds
  up everybody who wants the same berth, until they get an error after 2 seconds. Only the sales pool has this limit: whoever cancels or joins the waitlist has to wait for their turn.
  A copy of a request that is still being saved waits for the original in the same way. It goes on trying for a second, and then gets the same booking or `just_sold`, which
  says to send it again with the same key.
- **No step starts that could not end in time.** Each step has its own limits, but several long steps in a row could pass the 5 seconds after which a shutdown cuts a request off (SEC-013).
  So before each step the server adds the longest time it can take. If that is too much, the answer is `busy`.
- **The connections are opened before the server takes requests, and stay open** (SEC-045). By default, a request opens a connection when none is free, and the pool closes it after ten idle seconds. In a flood, opening one
  took longer than a request may wait. The server then lost its connections and could not open new ones: with 800 clients joining a line at once, it had a single one left, and 43 to 46 people got a place. With all of them open from the start, 310 to 332
  did. So the server opens them first, and once a second those that are missing, for example after a restart of the database. It also starts if there is no database yet.
  Opening may take 2.5 seconds, although a request for a berth gives up after half a second. pg has one limit for both, and it is not enough to open the connections early: when all of them were cut in the middle of a
  flood, only the pools with a limit of 2 seconds got theirs back. Now a request gives up, but the connection is still opened, and the next request gets it.
  The price: 22 connections that PostgreSQL keeps ready day and night. With 100 allowed, that is enough for three servers and their workers.
- **When too many are already waiting for a connection,** the answer is `503` with `busy` at once, instead of an error 500 after 2 seconds.
- **When PostgreSQL ends a statement because it took longer than its limit, or waited too long for a lock,** the answer is `busy` too, and not an error 500. That happens mostly to people who wait for their turn to join a blocked line, or to cancel in it: they may wait for
  2 seconds. Nothing was saved then, and that is certain: PostgreSQL switches the limit off before it saves (tried with a trigger that sleeps past the limit while it saves: the row was there, and no error came). So the same request can be sent again, and
  a turn in the waiting room is renewed (0022). Joining also keeps its connection, because opening a new one takes longest when the line is blocked.
  It is different when the server itself stops waiting, half a second later, because PostgreSQL has gone quiet. Then nobody knows whether the booking was saved. That stays an error 500, and a repeat with the same key finds out.
  **In the log,** such a statement is a warning, and not a note as for ordinary crowding. If it was a payment, there is an error with the number of the payment as well: if it can never be stored, somebody has paid and gets nothing, and
  only a person can find out why (SEC-051). The refusal still takes one line, for a payment two, so a rush does not write more than before.

## Consequence: the search for a free berth

The pools only help if each connection is free again soon. Before the waiting room, the search for a free berth was what filled the database.

- **What happened.** In a run with 125 people a second for 40 seconds (seed 1, one train with 576 berths, 2 processor cores for PostgreSQL), the search took 182 of the 188 seconds that the twelve costliest statements took together.
  For nearly every search, PostgreSQL read all clashing bookings and compared each berth with each of them. It had counted the table before the sale and believed it to be almost empty.
- **What did not happen.** Answers became slow all at once, and a change of the plan in the middle of the run seemed to explain that. The plans of that run
  (`npm run rush -- --people 5000 --seconds 40 --steady --plans file.log`) show the opposite: the plan was the same from the first second, and PostgreSQL never counted the table during the run.
  The work grew with every berth sold, until both cores were full.
- **What we do.** The search makes one list of the taken berths and looks each berth up in it (`NOT IN`). The answers are the same, and statistics from before the sale no longer make it slow. Fresh ones could, until the index described below.
  [free-berths.test.ts](../../tests/adversarial/free-berths.test.ts) compares the answers with a search by hand on random sales, and counts the rows that PostgreSQL handles on a full train.
- **Its limit.** PostgreSQL keeps the list as a hash table only while it expects it to fit into `work_mem` times `hash_mem_multiplier`, which is 8 MB by default. That was enough for 206,000 taken
  parts on one train and day, and too little for 266,000. Beyond it, each berth is compared with the whole list. One train with 1,440 berths and 60 parts has 86,400 if every part is sold by itself. So
  `work_mem` must not be made much smaller: with 1 MB, that train would be past the limit.
- **The rule for joining the waitlist had the same problem,** and it matters more there: whoever joins checks that no berth is free while they have the turn of the whole line (0020), so everybody behind them
  waits too. In one run with 200 people a second for a minute, 30 of 100 of them asking for the waitlist (an assumption), this check and the waiting for the turn took 67 of the 69 seconds that joining took.
  The rule now makes the same list ([0014-joining-with-one-list.sql](../../migrations/0014-joining-with-one-list.sql)), and gives the same answers. PostgreSQL keeps the plan of such a check for as long as a connection
  lives, so the test also joins on a connection that has joined many times while the train was emptier.
- **Fresh statistics could make both slow as well (SEC-043).** With 601,000 cancelled bookings on one run and seven other full trains beside it, the search read all 1.2 million bookings: 214 to 244 ms instead of
  about 4. So did the rule for joining, the first time that a connection used it: 185 ms, while it had the turn of the line.
  - **Why.** PostgreSQL multiplies the share of the bookings that belong to this run by the share that is held or confirmed, as if the two had nothing to do with each other. So it expected 177,000 taken parts instead of 5,184. It takes
    both: with only the cancelled bookings it expected 5,075, and with only the other trains 817. Whether it then reads the whole table also depends on how large the index has grown.
  - **What we do.** An index whose key is "the run, if the booking is held or confirmed". PostgreSQL counts the values of such a key by themselves, so there is nothing to multiply. It expected
    1,399 units of work with it, and 42,132 for the whole table. The search took 4 ms, and the index has 4 MB ([0016-taken-by-run.sql](../../migrations/0016-taken-by-run.sql)). The search and the rule both ask for this key.
  - **What did not help.** A small index on the run alone, of held and confirmed bookings only: PostgreSQL still multiplied, and still read the whole table. Statistics about run and status together: the number was
    right, but PostgreSQL does not use them for the price of an index.
  - **The price.** One more index to write. A hold took 1.25 ms with it and 1.18 ms without, a cancellation 1.43 and 1.46 ms (3,000 of each, median of 3 runs, without waiting for the disk). The runs differed by more than that.
    On a full train with 86,400 taken parts, searching for a single part took 18 ms instead of 14.
  - **The slow search could not be repeated on 2027-01-01.** `npm run bench:search` fills the table the same way, and the search from before the index no longer reads the whole table. Neither did the program code from before the index. Why it did in December is not known.
    PostgreSQL still expects 177,000 taken parts. But it prices its old index at 45,362 while the table has not been cleaned yet, and reading everything at 55,515, so it stays just below the edge. With the new index, the price is 9,198. After cleaning, both are about the same (9,293 and 9,697).
    **So the index is shown to keep the search away from that edge.** It is also a little quicker when eight buyers at once want the whole journey: 20 to 28% more searches a second in three runs. For random parts of the journey there is no difference. It stays, because its price is small, and the edge is real.
  - **How it was measured in December.** PostgreSQL in a container with 2 processor cores and 1 GB, one asker, median of 7. Ended bookings still have to be removed some day (SEC-018), because they fill the disk.

## Akshay's reasoning

Not given yet.

## What would change my mind

The server's thread is more than 80% busy while the database still has time to spare. Then it takes several processes. Or one pool often stands idle while
another one has people waiting.
