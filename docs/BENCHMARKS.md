# Benchmarks

Every measured number, with what is needed to reproduce it. No number goes in the README unless it is here.
All load is simulated.

## Hardware

One laptop, described in [SPEC.md](SPEC.md#hardware-and-load).

Since 2026-12-29 compose.yaml limits the database to 2 of the 8 logical cores and 1 GB of memory. **All results below were measured before that, without a
limit,** and before a booking became a hold (Gate 3). So the same commands now give other numbers. The benchmark prints the limits
that it ran with. Gate 4 measures everything again.

## Results

| Date | Gate | What was measured | Result | Hardware | Commit | Command |
|---|---|---|---|---|---|---|
| 2026-12-27 | 2 | Speed of five ways to handle a race for berths | [Table 1](#1-the-race-for-berths-speed) | Laptop | a66f7e2 | `npm run bench` |
| 2026-12-27 and 2026-12-29 | 2 | Safety of the same race, until each way had gone for a berth a million times | [Table 2](#2-the-race-for-berths-safety) | Laptop | a66f7e2, 58e12e8 and 33c7870 | `npm run bench -- --tries 1000000 --fast-saves`, more than once |
| 2026-12-29 | 2 | The same race without the rule in the database | [Table 3](#3-the-same-race-without-the-rule) | Laptop | 33c7870 | `npm run bench -- --seconds 10 --without-rule` |

## 1. The race for berths: speed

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

## 2. The race for berths: safety

The same buyers as in table 1, but each way goes on until it has gone for a berth a million times. A try that finds no free berth ("sold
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

## 3. The same race without the rule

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
