# Benchmarks

Every measured number, with what is needed to reproduce it. No number goes in the README unless it is here.
All load is simulated.

## Hardware

One laptop, described in [SPEC.md](SPEC.md#hardware-and-load). **The load tool, the server and the database share it.** In all of Gate 4, the database may use 2 of the 8 logical cores and 1 GB of memory, the server one core and
512 MB, and each of the three programs that play the crowd one core. Your numbers will differ from ours, also on the same computer.

## Results

| Date | Gate | What was measured | Result | Commit | Command |
|---|---|---|---|---|---|
| 2026-12-31 and 2027-01-01 | 4 | The rush: 100,000 people in a minute | [Table 1](#1-the-rush) | fa83051 and 21086df | `npm run rush -- --door 80 --waiting 30 --elsewhere 1 --patience 900 --seed 2` |
| 2027-01-01 | 4 | How many people a second the system can serve | [Table 2](#2-the-saturation-curve) | fa83051 and 21086df | `npm run rush -- --people 24000 --seconds 60 --steady --door 100000 --waiting 30 --seed 1` |
| 2027-01-01 | 4 | The door, with a line that is always there | [Table 3](#3-a-line-that-is-always-there) | fa83051 | `npm run rush -- --people 18000 --seconds 60 --steady --door 100 --waiting 30 --patience 300 --seed 1` |
| 2026-12-30 | 4 | Two optimisations, predicted and measured | [Table 4](#4-two-optimisations-predicted-and-measured) | 33d8737, c7066c8, 6e7fe25 and 33405fd | `npm run rush -- --people 12000 --seconds 60 --steady --seed 1`, on each commit |
| 2027-01-01 | 4 | The search for a berth, with 600,000 cancelled bookings | [Table 5](#5-the-search-with-many-cancelled-bookings) | ac52d4b | `npm run bench:search` |
| 2027-01-01 | 4 | Killing servers, workers and PostgreSQL | [Part 6](#6-killing-everything) | fa83051 | `npm run chaos` |
| 2027-01-01 | 4 | Five ways to handle a race for berths, with and without the limit of 2 cores | [Table 7](#7-the-race-for-berths-with-the-holds-of-gate-3) | fa83051 and 21086df | `npm run bench` |
| 2026-12-27 | 2 | The same five ways, before holds and limits | [Table 8](#8-the-race-for-berths-speed) | a66f7e2 | `npm run bench` |
| 2026-12-27 and 2026-12-29 | 2 | Safety of the same race, until each way had gone for a berth a million times | [Table 9](#9-the-race-for-berths-safety) | a66f7e2, 58e12e8 and 33c7870 | `npm run bench -- --tries 1000000 --fast-saves`, more than once |
| 2026-12-29 | 2 | The same race without the rule in the database | [Table 10](#10-the-same-race-without-the-rule) | 33c7870 | `npm run bench -- --seconds 10 --without-rule` |

## How to read the Gate 4 tables

- **The target** is that 99 of 100 people who are let in hear their answer within 0.5 seconds ([0006](decisions/0006-laptop-and-half-second-target.md)). It is only about people who have been **let in** by the waiting room ([0022](decisions/0022-waiting-room.md)). How
  long they stood in line before that is beside it, and it is minutes, not seconds.
- **When a run counts.** The load tool notes how many requests it sent more than 50 ms late, and how many answers it may have read that late. If either is over 1%, the tool or the laptop was too slow, and the
  run does not count. That was fixed before the first run.
- **A run that does not count is repeated once,** and both are in the table. A run with a bad result is never repeated for that. A seed decides what each simulated person wants and when they come.
- After every run, a program compares the whole database with what people were told. **No run in this document broke one of the promises I1 to I4 or I6.**

## 1. The rush

100,000 people want a berth on one train with 576 berths within a minute, a third of them in the first ten seconds. 30 of 100 ask for a place on the waitlist if nothing is free, and 1 of 100 wants another, quiet train. Both shares are assumptions.
Times of those let in are in milliseconds.

| People let in a second | Seed | Counts? | Let in: half / 99% | Target kept? | Time in line: half / 99% | Last answer after | Line for the quiet train: half / 99% | Requests a person |
|---|---|---|---|---|---|---|---|---|
| **80** | 1 | no: 1.0% sent late, 1.3% perhaps read late | 86 / 485 | | 209 / 367 s | 430 s | 214 / 366 s | 3.7 |
| **80** | 1, again | no: 1.2% and 1.4% | 101 / 463 | | 209 / 368 s | 430 s | 215 / 367 s | 3.7 |
| **80** | 2 | yes | 92 / 400 | yes | 205 / 364 s | 426 s | 212 / 364 s | 3.7 |
| **80** | 3 | yes | 96 / 463 | yes | 209 / 372 s | 434 s | 225 / 373 s | 3.8 |
| **80** | 4 | yes | 108 / 506 | **no, by 6 ms** | 207 / 367 s | 430 s | 210 / 366 s | 3.7 |
| 100 | 1 | yes | 171 / 575 | no | 169 / 290 s | 352 s | 173 / 289 s | 3.3 |
| 100 | 2 | no: the laptop went to sleep during the run | 165 / 608 | | 173 / 293 s | 356 s | 178 / 294 s | 3.4 |
| 100 | 2, again | yes | 136 / 509 | no | 167 / 286 s | 348 s | 172 / 286 s | 3.3 |
| 100 | 3 | no: 44% sent late, because Windows was busy after waking up | 57 / 8,532 | | 213 / 398 s | 424 s | 235 / 394 s | 5.3 |
| 100 | 3, again | no: 1.2% perhaps read late | 111 / 541 | | 170 / 291 s | 354 s | 181 / 292 s | 3.3 |

- **With 80 people a second, the target was kept in two of the three runs that count,** and missed by 6 ms in the third. So it is close to what this laptop can do, and not safe.
- **The price of 80 instead of 100** is a longer wait: the last person hears their final answer about 80 seconds later.
- Seed 4 was run because seed 1 had failed to count twice. That was written down before it ran.
- Seed 1 may have failed through us: commands that we started during these runs woke up the virus scanner of Windows, and some of the seconds in which the tool was late are the same.
- In the runs that count, every person got a final answer, and no request stayed without one. Of those let in, about 3,400 got a berth and 28,700 a place on the waitlist. Nearly all others heard "sold out" from the server's memory ([0023](decisions/0023-what-is-cached.md)), without being let in.
- **Before people were told different times to come back** (0022), with 100 people a second and seed 1, 86,164 requests for a berth got no answer within ten seconds, and the tool could not keep up either (commit eef3cda, does not count). Afterwards there was none in any run that counts.

## 2. The saturation curve

Nobody waits in front of the door here (`--door 100000`), and people arrive evenly for 60 seconds. For another point, change `--people`: 24,000 are 400 a second. Three runs for each point, seeds 1 to 3. All count, but for one at 600 that was repeated.

| People a second | Let in, 99% within (three runs) | "Busy" answers, in % of all served | Database, in % of one core (limit 200), half of the time |
|---|---|---|---|
| 100 | 39, 47 and 163 ms | 0 | 21 to 24 |
| 150 | 44, 52 and 55 ms | 0 | 26 to 28 |
| 200 | 50, 50 and 63 ms | 0 | 33 to 38 |
| 300 | 66, 73 and 212 ms | 0 | 50 to 58 |
| 400 | 275, 436 and 445 ms | under 0.1 | 77 to 80 |
| **500** | 518, 744 and 776 ms | 0.7, 73 and 110 | 113, 195 and 195 |
| 600 | 768, 771 and 782 ms | 115 to 120 | 197 and 198 |

- **The system is full between 400 and 500 people a second.** What gets full is the database: it uses both of its cores. The server's own core is at 48 to 83% then, and the load tool sent fewer than 0.1% late in all runs that count.
- From there on, more people do not get slower answers but a refusal: whoever finds no free connection within half a second hears "busy" and comes back. That is why there can be more "busy" answers than people served, and why the 99% hardly grows from 500 to 600.
- At 600, the first run with seed 2 did not count (1.2% sent late). It had 99% within 1,979 ms.
- At 500, the database stayed below its limit in one of the three runs, and that one missed the target by only 18 ms. So 500 is the edge itself.
- The rush lets in far fewer, because there the opening crowd comes on top, and nearly everybody who is let in joins the waitlist, one after the other.

## 3. A line that is always there

300 people a second for 60 seconds, so that there is a line in front of the door nearly all the time, but no opening crowd. For another door, change `--door`. All nine runs count.

| People let in a second | Let in, 99% within (seeds 1, 2, 3) | Time in line, half / 99% |
|---|---|---|
| 100 | 307, 251 and 468 ms | 32 / 38 s |
| 150 | 481, 431 and 323 ms | 6 / 11 s |
| 200 | 490, 520 and 519 ms | 3 / 4 s |

## 4. Two optimisations, predicted and measured

Each prediction was written down before the code was changed. A difference counts as a gain only if all three runs after the change are better than all three before it, and the middle ones differ by at least 20% and by more than the three runs before differ
from each other. People arrive evenly for 60 seconds, and there was no waiting room yet. The tables show the middle of three runs, with the lowest and highest where they matter.

**First: the search for a free berth makes one list of the taken berths,** instead of comparing every berth with every booking ([0024](decisions/0024-one-process-and-separate-pools.md)). Before: 33d8737, after: c7066c8.

| What | Before | Predicted | After | Right? |
|---|---|---|---|---|
| One search, 200 people a second | 54.2 ms | at most 3 ms | 1.3 ms | yes |
| Served once the train is full, 99%, 400 a second | 1,073 ms | under 500 ms | 270 ms | yes |
| The same, 800 a second | 1,390 ms | over 500 ms | 423 ms (322 to 512) | **no**, better than predicted |
| Database at 200 a second | 196% of a core | at most 50% | 56% | **no** |
| Database at 400 a second | 200% | at most 100% | 197% | **no** |

It is a gain by our rule at 100, 150, 200 and 400 people a second. Before, the system was full at 100 a second, and after it at about 400. The three runs at 800 before the change do not count, because the tool was too slow.

**Second: the rule for joining the waitlist makes the same list** (0024). 30 of 100 people ask for the waitlist (`--waiting 30`). Before: 6e7fe25, after: 33405fd.

| What | Before | Predicted | After | Right? |
|---|---|---|---|---|
| The rule, for each person who joins, 200 a second | 13.6 ms | at most 1.5 ms | 1.4 ms | yes |
| Waiting for one's turn to join, 200 a second | 17.0 ms | at most 3 ms | 2.3 ms | yes |
| A place in line, 99%, 200 a second | 597 ms | at most 100 ms | 518 ms (45 to 855) | **no** |
| The same, 400 a second | 1,015 ms | at most 500 ms | 817 ms | **no** |
| "Busy" answers, 400 a second | 64,825 | at most half | 52,513 | **no** |
| Database at 200 a second | 169% of a core | at most 75% | 86% | **no** |

- By the condition written down beforehand, this prediction was **wrong**: a place in line at 400 a second still took more than 500 ms.
- What is a gain by our rule: twice as many people got a place in line at 400 a second (1,782 before, 3,959 after), 44% fewer stayed without a final answer, and the database had about half as much to do at 200 a second. **No answer time that a buyer sees counts as a gain.**
- One run after the change did not count (400 a second, seed 1), and was repeated once.

## 5. The search with many cancelled bookings

One train with 576 full berths has 601,344 cancelled bookings, and seven other trains are full: 1.2 million bookings in all. One or eight buyers search for a berth all the time and find none. The search as it is now uses an index that was added for exactly this case (SEC-043, [0024](decisions/0024-one-process-and-separate-pools.md)).
Three rounds of 5 seconds for each row. The command also runs a third way, today's search with the index taken away.

| Journeys | Search | Finished a second: one / eight at once | 99%, eight at once |
|---|---|---|---|
| The whole journey | as it is now | 278 / 257 | 91 ms |
| The whole journey | as it was before the index | 254 / 201 | 96 ms |
| Random parts of it | as it is now | 293 / 302 | 88 ms |
| Random parts of it | as it was before the index | 321 / 305 | 88 ms |

What PostgreSQL believes before it searches, for the whole journey. 5,184 parts are really taken. The prices have no unit, and the cheapest way is chosen.

| Search | Expects taken parts | Price, table not cleaned yet / cleaned | Price for reading the whole table |
|---|---|---|---|
| As it is now | 886 | 9,198 / 9,293 | 61,549 |
| As it was before the index | 177,348 | 45,362 / 9,697 | 55,515 |

- **The search stays quick with many cancelled bookings.** None came near the limit of one second.
- **Without the index it was just as fast, or nearly.** That was not expected. The index had been added because such a search read the whole table and took 214 to 244 ms on 2026-12-30, and the security audit measured the same by itself. We could not repeat that on 2027-01-01, with five
  set-ups, one of them with the program code from before the index. Why not is not known.
- **What the index is shown to do:** it keeps the search away from the edge. Before, and until the table was cleaned, the old way was priced at 82% of reading everything, so a little more could tip it over. Now it is 15%.
  And with eight buyers at once who want the whole journey, 20 to 28% more searches finished, in three runs of this benchmark and its earlier versions. For random parts of the journey there is no difference.

## 6. Killing everything

`npm run chaos` ran for a minute and a half with two servers and two workers. 13 servers, 19 workers and PostgreSQL itself (6 times) were killed in the middle of their work. Nothing was lost, nothing was done twice, and nobody in line was passed over.

## 7. The race for berths, with the holds of Gate 3

The same race as in table 8, with today's code: every sale is now a hold with a price and a deadline. 40 buyers at the same moment, 60 seconds for each way, one run for each column. The database was a PostgreSQL of its own, with the version, settings and memory of compose.yaml.
For the column without a limit, take out `cpus: 2` of `db` in compose.yaml and start the database again.

| Way | Berths a second, 2 cores | Slowest 1% took at least | Berths a second, no limit | Slowest 1% took at least |
|---|---|---|---|---|
| Rule and retry (used by the server) | 109 | 493 ms | 355 | 156 ms |
| Lock the train run | **149** | 277 ms | 142 | 231 ms |
| Lock one berth | 121 | 384 ms | **382** | 123 ms |
| Version number per train run | 19 | 1,182 ms | 23 | 1,290 ms |
| Serializable transactions | 29 | 1,201 ms | 77 | 1,045 ms |

- **With 2 cores, the order changes:** locking the train run is then ahead. Without the limit, the order and roughly the numbers of Gate 2 are back. So the limit makes the difference, and not the larger statements of Gate 3.
- The lock on the train run is the only way that sells as much with 2 cores as without a limit.
- 40 buyers at once is more than the real server allows. It has 8 connections for sales (0024), and the waiting room in front of them.
- No request failed, and no berth was sold twice.

## 8. The race for berths: speed

**Measured in Gate 2:** without a limit on the database, and before a booking became a hold. Table 7 has today's numbers.

40 buyers at the same moment want berths on one train with 72 berths and 6 stops. Every buyer wants a random journey. After 500
buyers, all move on to the next day's train. [0013](decisions/0013-races-rule-and-retry.md) describes the five ways, and all of
them share the retry of [0014](decisions/0014-retry-with-a-random-free-berth.md).

- The benchmark calls the booking code directly, so HTTP is not measured.
- Each way is written in the fastest shape that we found for it, in [strategies.ts](../bench/strategies.ts).
- Each way ran for 60 seconds, in six rounds of 10 seconds. The ways took turns, so a slow moment of the laptop did not hit only
  one of them. The whole benchmark ran twice, and each cell shows both runs.
- A "try" is one look for a free berth and one attempt to book it. Times go from the request to the final answer.

| Way | Berths sold per second | Buyers answered per second | Middle time | Slowest 1% took at least | Tries per buyer | Told "try again" |
|---|---|---|---|---|---|---|
| Rule and retry (used by the server) | 340 and 325 | 867 and 826 | 38 and 40 ms | 148 and 160 ms | 1.5 and 1.5 | 0 and 0 |
| Lock the train run | 142 and 139 | 375 and 370 | 88 and 87 ms | 212 and 222 ms | 1.0 and 1.0 | 0 and 0 |
| Lock one berth | 399 and 336 | 1,055 and 886 | 33 and 38 ms | 117 and 147 ms | 1.2 and 1.2 | 0 and 0 |
| Version number per train run | 21 and 22 | 64 and 65 | 687 and 679 ms | 1,296 and 1,190 ms | 5.1 and 5.1 | 42% and 40% |
| Serializable transactions | 80 and 72 | 188 and 166 | 80 and 98 ms | 1,033 and 1,053 ms | 5.5 and 5.3 | 3% and 5% |

- No request failed, and no berth was sold twice. A separate query checks that by comparing the stops itself, without the rule
  in the database or its index.
- "Lock one berth" was ahead of "rule and retry" in both runs. It sold 17% and 3% more berths per second, and answered 22% and 7% more
  buyers. The same way moved by up to 16% between the runs, so the size of the gap is uncertain.
- Not measured: buyers of many trains at the same moment.

## 9. The race for berths: safety

The same buyers as in table 8, but each way goes on until it has gone for a berth a million times. A try that finds no free berth ("sold
out") does not count, because it races with nobody. Each row adds up two or three runs.

| Way | Tries | Went for a berth | Buyers answered | Berths sold | Told "sold out" | Told "try again" | Failed | Berths sold twice |
|---|---|---|---|---|---|---|---|---|
| Rule and retry (used by the server) | 2,000,045 | 1,000,920 | 1,617,508 | 618,383 | 999,125 | 0 | 0 | 0 |
| Lock the train run | 2,750,000 | 1,030,113 | 2,750,000 | 1,030,113 | 1,719,887 | 0 | 0 | 0 |
| Lock one berth | 2,040,060 | 1,011,323 | 1,655,293 | 626,556 | 1,028,737 | 0 | 0 | 0 |
| Version number per train run | 1,450,183 | 1,061,367 | 640,886 | 251,683 | 388,816 | 387 | 0 | 0 |
| Serializable transactions | 1,450,234 | 1,224,890 | 390,904 | 161,692 | 225,344 | 3,868 | 0 | 0 |

- The rule in the database was on, as it is for every way (0009). The last column comes from the separate query described above.
- To save time, these runs did not wait for the disk after every sale (`--fast-saves`), and they ran one after the other, some of them next to
  other work on the laptop. So their speed says nothing about the real server, and is left out.
- The runs used three versions of the booking code. Between them, only the handling of repeated requests changed.
- They were made before a booking became a hold with a deadline (Gate 3).

## 10. The same race without the rule

What each way does on its own, if the rule against double sales is taken out of the database. 40 buyers at the same moment, 10 seconds for each way.

| Way | Berths sold | Pairs of sales that clash | Safe on its own |
|---|---|---|---|
| Rule and retry | 10,683 | 63,580 | No. Without the rule, nothing refuses a sale |
| Lock the train run | 1,364 | 0 | None seen |
| Lock one berth | 4,737 | 812 | No. A buyer can get the lock just after a sale that their look did not see |
| Version number per train run | 300 | 0 | None seen |
| Serializable transactions | 971 | 0 | None seen |

- This command ends with an error, because it finds clashes. That is what it is for.
- 10 seconds without a clash prove nothing. They only fail to show one.
