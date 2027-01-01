# 0025: Several servers share one line, kept in one row of PostgreSQL

- **Date:** 2027-01-01, changed on 2027-01-02 (one call for a batch, how empty numbers travel, the parts of the speed)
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
- **One batch at a time for each server, and a batch is one call** of a function in the database. It locks the row, takes the time, moves the door by the time that has passed since the last change, gives numbers to the newcomers, and says how far everything is.
  - **Why one call:** if our program locked the row and then computed, a server that freezes in between would hold the row, and nobody would get a number until PostgreSQL ends its transaction after 5 seconds. A server with a full processor would do the same a little, all the time.
  - **The time is taken in a statement after the lock.** A statement that waits for a row can use a time from before its wait ([how PostgreSQL goes on after a wait](https://www.postgresql.org/docs/18/transaction-iso.html)). So the function takes `clock_timestamp()` once it has the row: `now()` stands still inside a function.
    Only the locked row is fresh in the statement that waited. Everything else, such as the notes of the other servers, is read in a later statement.
  - **No crowd after a pause.** One step of the door covers at most a second, and a quiet time does not add up, as in 0022. So neither a database that was away nor a clock that jumps ahead lets in a crowd. A clock that is set back neither moves the door back nor stops it: that step counts as no time, and the next one counts from the new time.
  - The row changes up to 300 times a second. PostgreSQL can reuse the space of old versions on the same page only if no changed column has an index and the page has room
    ([HOT](https://www.postgresql.org/docs/18/storage-hot.html)). So the table gets no index on them and a low `fillfactor`. In the trial below, all 30,361 changes found room.
- **Between two batches, each server answers from its copy of the row.** "Queued" needs no question to the database. That matters most: in the rush, seven of ten requests only hear "queued" (measured below).
  A number that is higher than the copy's last one may come from another server. Then the next batch decides, so a forged one costs no question of its own (SEC-046). It never raises the last number: only the count of newcomers does.
- **The pause before asking again grows with the line** (0022), so each server needs the length of the whole line. That is in its copy as well.
- **Renewed turns need one more shared number:** the seconds for which the door has been open (0022). All servers sign with the same secret, so any of them can read any ticket.
- **The server has no right to write these tables,** only to call the function, which runs with the rights of their owner. The function takes at most 2,000 newcomers at once, so nobody can write a huge number into the row (SEC-046).
- **At most 2,000 newcomers wait for a batch in each server.** Whoever comes on top of that hears `busy`. Otherwise they would fill the memory while the row is slow.

### Empty numbers travel once a second, in the same call as the door

Whoever hears "sold out" in line empties their number (0022). All servers have to know that, or one of them would take an emptied ticket for a good one. The marks are blocks of 1,024 bits in a table of their own. Three ways, tried on 2027-01-02 in a PostgreSQL of its own with two cores:
3,300 newcomers a second, and after about six seconds up to 20,000 people a second who leave. One run of 14 seconds each:

| Marks | Batch, half / 99%, one server | Batch, half / 99%, three servers | Database, share of one core, three servers | Written for the log of changes, three servers |
|---|---|---|---|---|
| none (nobody leaves) | 4.2 / 7.6 ms | 3.9 / 33.6 ms | 10% | 0.6 MB |
| with every batch | 4.6 / 8.7 ms | 5.3 / 17.6 ms | 22% | 11 MB |
| once a second, in a call of their own | 4.2 / 6.2 ms | 4.0 / 37.7 ms | 11% | 0.6 MB |
| **once a second, in the same call as the door** | 4.3 / 6.3 ms | 6.8 / 42.9 ms | 16% | 0.8 MB |

- **The times say little:** most of each is saving to the disk, and the 99% jump between 15 and 43 ms for three servers whatever the marks do. The longest batch of all, 146 ms, was one of the chosen way. One run each cannot say why. What differs is the work: with every batch, the servers also got 69,510 blocks back instead of 1,705, and have to read them on the thread that is full first.
- **Why in the same call:** the door skips an empty number for free. If the marks came separately, a server could see the door behind a number before it sees that the number was emptied, and take the ticket for a turn. Then somebody could take thousands of numbers, empty them, and use them elsewhere as turns that the door never counted.
  In one call, the database checks the marks at the moment when it grants the turn, and each server gets the door together with the marks it has just passed. A mark that arrives after the door has passed changes nothing: that number has cost its time like any other.
- **The price:** a number that was emptied less than a second ago may still cost the door its time.

### Each server gives its part of the speed

- Each server has a fixed name (`SERVER_NAME`) and knows how many share the line (`QUEUE_SERVERS`). Its part is the speed divided by that number. Each batch notes that the server is alive, and whether its sales are busy. A busy server gives a tenth of its part (0022). A note counts for two seconds, so a server that is gone gives none.
  So one stuck server of three slows the door down by a third, and never stops it.
- **A fixed name, and not a new one for each start:** during a restart, the old and the new process of one server share one part. And the database never counts more than the whole speed, whatever the servers say.
- The seconds for which the door has been open follow the same sum, so a turn lasts longer while the door is slower.
- So that the notes stay fresh, each server sends a batch twice a second also when nobody comes. That is a small change each time, for ever.

### The end of a turn

It needs the place of the door 90 open seconds ago. A small table has one row for each of the last open seconds. It survives a restart, so a crash no longer makes turns longer.

### What the first rushes say

100,000 people in a minute, 30% of them want the waitlist, one server with one processor core, on one laptop, 2026-12-31 and 2027-01-01. Four runs that count, two with a door of 100 people a second and two with 80:

- **The server's thread is the first thing that is full, but not because of sales.** In seconds 30 to 60 the server used 95 to 99% of its core on average, with about 2,600 requests a second. In the first ten seconds it was 75 to 88%, with 3,500 requests a second and peaks at the whole core. In one run everybody waited in second 6,
  also for "queued", which needs no database: up to 2.2 seconds. More servers help exactly here.
- **The line for the waitlist is not made faster by more servers.** Whoever joins has the turn of that line alone (0020), and one line takes about 130 people a second. So the door has to stay as slow as it is, however many servers there are.

### One line for everybody, or one for each train run?

Provisional: one for everybody, as today. The table has a key for the line, so that several lines are possible later without building it anew. Nothing else is built for it.

- **For one line:** everybody is treated alike, the speed needs no dividing, and there is one row to lock and to understand.
- **For a line for each run:** with one line, a single client can take tens of thousands of numbers and put minutes between everybody else and the door, for every train (SEC-048). More servers make that faster, and the door stays as slow. Whoever wants a quiet train also stands behind the crowd of the popular one:
  in the runs above, half of them waited about 3 to 4 minutes. With a line for each run, both would hit one train instead of all.
- **What it would need:** the run has to exist before it gets a line, or a client fills the table with invented ones. And the speed must not be shared equally between the lines, or a client that stands in a hundred quiet ones takes the door away from the popular train.
- Neither replaces a limit for each client (Gate 6).

### Known limits

- **A server that dies between taking numbers and answering** leaves numbers that nobody has. The door passes them at its usual speed. That is at most one batch: the newcomers of about 10 ms in a rush, and never more than 2,000. The same happens if the answer of the database gets lost.
- **Marks that have not travelled yet** are lost when a server dies. Then the door also passes those numbers at its usual speed.

### What stays true

The order is by arrival within one server, and within about a batch (10 ms) between two servers. The room still decides only when somebody may ask, so I1 to I6 do not depend on it.

## Akshay's reasoning

Not given yet.

## What would change my mind

A batch waits longer than about 50 ms for the row in the rush, or the line takes more than a tenth of the database's time. Then the numbers belong in a program made for counting. Or one server turns out to be enough, with a second one only standing by.
