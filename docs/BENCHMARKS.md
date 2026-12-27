# Benchmarks

Every measured number, with what is needed to reproduce it. No number goes in the README unless it is here.
All load is simulated.

## Hardware

One laptop, described in [SPEC.md](SPEC.md#hardware-and-load).

## Results

| Date | Gate | What was measured | Result | Hardware | Commit | Command |
|---|---|---|---|---|---|---|
| 2026-12-27 | 2 | Speed of five ways to handle a race for berths | [Table 1](#1-the-race-for-berths-speed) | Laptop | a66f7e2 | `npm run bench` |
| 2026-12-27 | 2 | Safety of the same race, with a million tries for each way (two of the five ways so far) | [Table 2](#2-the-race-for-berths-safety) | Laptop | a66f7e2 | `npm run bench -- --tries 1000000 --fast-saves rule`, and the same with `berth-lock` |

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

The same buyers as in table 1, but each way goes on until it has made a million tries.

| Way | Tries | Buyers answered | Berths sold | Told "sold out" | Told "try again" | Failed | Berths sold twice |
|---|---|---|---|---|---|---|---|
| Rule and retry | 1,000,024 | 802,884 | 307,243 | 495,641 | 0 | 0 | 0 |
| Lock one berth | 1,000,026 | 799,927 | 303,057 | 496,870 | 0 | 0 | 0 |

- The other three ways have not been run yet.
- The rule in the database was on, as it is for every way (0009). The last column comes from the separate query described above.
- To save time, these runs did not wait for the disk after every sale (`--fast-saves`), and they ran one after the other. So their speed
  says nothing about the real server, and is left out.
