# 0025: Several servers share one line, kept in one row of PostgreSQL

- **Date:** 2027-01-01
- **Gate:** 5
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it. Nothing of this is built yet

## Question

The waiting room (0022) lives in the memory of one server. With three servers, each would count for itself: they would give out the same numbers, let in three times as many people, and take each other's
higher numbers for forged ones. How do they share one line, with one door that moves at one speed?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| One row in PostgreSQL, asked in batches: each server collects its newcomers for about 10 ms and takes all their numbers with one change of the row | Up to 100 small changes a second for each server, and about 10 ms more for each newcomer. Every server waits for the row in turn | The row is a queue of its own. If the database is slow, so is giving out numbers | Time a batch waits for the row, share of the database's time, changes that find room on the same page |
| Redis or Valkey: a counter for the numbers, and a small script for the door | One more program to run, watch and secure, and one more package. By default it can lose its last second | It is away: nobody gets a number, although the database could sell. It loses a second: numbers are given out twice | The same, and what is lost when it is killed |
| Blocks of numbers: server 1 gives out 1 to 100, server 2 gives out 101 to 200 | Almost nothing | Unfair: whoever reaches the second server stands behind people who have not come yet. The door also has to pass numbers that nobody took | How far the order is from the order of arrival |
| One server keeps the line, and the others ask it | Nothing new to install, but an address and a protocol between our own servers | That server is gone: no line, until another one takes over. Two of them at once are worse than none | Seconds without a line after a kill |

## Decision

One row in PostgreSQL, asked in batches. Without the database nobody can book anyway, so the line depends on nothing new.

- **A number is saved before anybody hears it.** So there is no reserve, nothing to jump over after a crash, and three known limits of 0022 go away with the code behind them: a crowd without an order after a crash,
  people who count skipped numbers after two crashes, and a server that forgets how long ago a turn came.
- **One batch at a time for each server.** It locks the row, takes the time, moves the door by the time that has passed since the last change, gives numbers to its newcomers, and reads how far everything is.
  - The time has to be taken in the statement AFTER the lock. A statement that waits for a row can use a time from before its wait ([how PostgreSQL goes on after a wait](https://www.postgresql.org/docs/18/transaction-iso.html)).
  - A clock that is set back must neither move the door back nor stop it.
  - The row changes up to 300 times a second. PostgreSQL can reuse the space of old versions on the same page only if no changed column has an index and the page has room
    ([HOT](https://www.postgresql.org/docs/18/storage-hot.html)). So the table gets no index on them and a low `fillfactor`, and we count the changes that did not find room.
- **Between two batches, each server answers from its copy of the row.** "Queued" needs no question to the database. That matters most: in the rush, seven of ten requests only hear "queued" (measured below).
  A number that is higher than the copy's last one may come from another server. Then the next batch decides, so a forged one costs no question of its own (SEC-046).
- **The pause before asking again grows with the line** (0022), so each server needs the length of the whole line. That is in its copy as well.
- **Renewed turns need one more shared number:** the seconds for which the door has been open (0022). It is saved already. All servers sign with the same secret, so any of them can read any ticket.

### What the first rushes say

100,000 people in a minute, 30% of them want the waitlist, one server with one processor core, on one laptop, 2026-12-31 and 2027-01-01. Four runs that count, two with a door of 100 people a second and two with 80:

- **The server's thread is the first thing that is full, but not because of sales.** In seconds 30 to 60 the server used 95 to 99% of its core on average, with about 2,600 requests a second. In the first ten seconds it was 75 to 88%, with 3,500 requests a second and peaks at the whole core. In one run everybody waited in second 6,
  also for "queued", which needs no database: up to 2.2 seconds. More servers help exactly here.
- **The line for the waitlist is not made faster by more servers.** Whoever joins has the turn of that line alone (0020), and one line takes about 130 people a second. So the door has to stay as slow as it is, however many servers there are.

### Not solved yet

- **Empty numbers** are marked in the memory of one server. The others would let the door walk past them slowly, or, worse, take an emptied ticket for a good one. They have to be shared, for example as blocks of bits in a small table that a batch changes together with the
  row. In a rush, tens of thousands leave within seconds, so this can cost more than giving out the numbers. Measure it before building on it. If it is too much: marks that travel only once a second. But then an emptied ticket must be checked against the
  table at the moment when its turn comes.
- **"Too busy, slow the door down"** is known to each server only about itself. Proposal: each server gives its own part of the speed. A server that is busy gives a tenth of its part (0022), and one that is gone gives none. For that, each batch notes that its server is alive, and a part counts for about two seconds after the last note.
  So one stuck server slows the door down by a third, and never stops it. The seconds for which the door has been open have to follow the same sum, because in the server of today they run as fast as the door moves.
- **The end of a turn** needs the place of the door 90 open seconds ago. A small table with one row for each open second would survive a restart.
- **One line for everybody, or one for each train run?** Provisional: one for everybody, as today. With one line, a single client can take tens of thousands of numbers and put minutes between everybody else and the door, for every train (SEC-048). Whoever wants a quiet train also stands behind the crowd of the popular one:
  in the runs above, half of them waited about 3 to 4 minutes. A line for each run, all sharing one speed, would keep both to one train. That is one row for each run instead of one row, and batches for different trains would not wait for each other. The price: the speed has to be divided between the lines, and a client could open many lines, one for each
  train and day that exist. It does not replace a limit for each client (Gate 6). This choice is best made before the row is built.

### What stays true

The order is by arrival within one server, and within about a batch (10 ms) between two servers. The room still decides only when somebody may ask, so I1 to I6 do not depend on it.

## Akshay's reasoning

Not given yet.

## What would change my mind

A batch waits longer than about 50 ms for the row in the rush, or the line takes more than a tenth of the database's time. Then the numbers belong in a program made for counting. Or one server turns out to be enough, with a second one only standing by.
