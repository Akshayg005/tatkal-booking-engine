# 0021: The rush is made by our own load tool, which sends at fixed times

- **Date:** 2026-12-29
- **Gate:** 4
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

What plays the 100,000 users of the opening minute? It has to share one laptop with the server and the database (0006).

Two things decide whether its numbers can be believed. It must send each request at the time that was planned for it, whether or not earlier
answers have come back. A tool that waits for an answer before it sends the next request slows down together with the server, and so hides
the very delays we look for. And it must play whole users: wait their turn, ask again, repeat with the same key, pay or not.

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Our own, with Node's built-in `http` | We write and test it, about 300 lines | A mistake in it looks like a result about the server, and nobody else has checked it | Its own delay: how late it sends compared with the plan |
| k6 2.4: a program of its own, users written in JavaScript | One more program to install and pin. It keeps a "virtual user" of [1 to 5 MB](https://grafana.com/docs/k6/latest/testing-guides/running-large-tests/) for everybody who is there | At 1,667 new users a second, each second that they stay costs 1.7 to 8.3 GB. If no virtual user is free, it leaves the next one out, and says how many it left out | Memory per waiting user; users left out |
| autocannon 9: a package that repeats requests, or short sequences of them, over a number of connections | One package, only for measuring | The rate one asks for is only a maximum: a connection waits for its answer before it sends again, so a slow server is asked less often | Rate asked for, and rate reached |

## Decision

Our own, `npm run rush`. A user who waits is one small object and one timer, so 100,000 of them fit into one process.

- **Times count from the plan.** An answer time starts when the request should have been sent, not when it was. The tool also reports how late it
  was itself. If more than 1 in 100 requests was sent more than 50 ms late, the run does not count, because then the tool was the bottleneck.
  The same limit holds for reading: for each answer the tool notes for how long it may have lain unread while the tool was busy with others, because that would look like a slow server.
- **Every run can be repeated.** A seed decides who comes when, who wants which journey, and who pays, cancels or does nothing. Only the server's answers differ. Each result carries its
  conditions: commit, limits, pools, number of people and seed.
- **Every kind of answer is counted by itself,** also time-outs and refused connections, with its own times. Quick refusals would otherwise make the slow successes look good.
- **It is tested against a server with known delays:** a fixed delay must come out as that delay, and one that stops answering for a second must show up as a second
  in the slowest answers. What it could not send in time is counted.
- **The arrivals:** a third of the users in the first ten seconds (about 3,333 per second), and the others evenly over the rest of the minute (about 1,333 per second). For the saturation curve, a
  steady rate that rises from run to run.
- **The train:** one, with 576 berths in one class and ten stops, so that nearly everybody comes in vain, as in a real rush.
- **Waiting for a berth:** with `--waiting 30`, 30 of 100 people ask for a place in line if nothing is free (0020). Everything else about them stays the same. The share is an assumption:
  nobody has measured how many real buyers would.
- **The waiting room** (0022): whoever hears `queued` asks again when the server says so, with the same key and the newest ticket. The tool reports how long people stood in line, beside the answer times of those who were let in.
  Whoever loses patience there is counted by themselves. `--door 200` changes how many people the room lets in per second.
- **People who want another train:** with `--elsewhere 1`, one in a hundred wants a quiet train with as many berths. All trains share one room, so these people wait behind the crowd of the popular one. Their waiting is reported by itself.
- **Everything runs in containers on one network of their own,** with fixed shares of the processor. Otherwise every request would go through the program with
  which Docker Desktop passes on ports from Windows, and we would measure that. The database is a new one each time.
- **Two times for every run, always side by side:** how long the request of somebody who was let in takes, which is what the target is about (0006), and how long people waited from
  their arrival to their final answer, which is what they feel.
- **Answers from memory are kept apart** (0023). Such a "sold out" comes within a few milliseconds and lets nobody in, so it would make the times of those who were let in look better than they are. The tool knows it by its missing ticket.
- **Times before and after the train is full are kept apart.** Full begins with the first second in which more people hear "sold out" than get a berth. The search for a free berth has
  more to do from then on, so one number for the whole run would mostly say how long the run went on after that moment. Comparisons use runs of the same length that pass it.
- **It says what else happened:** the busiest statements, and whether PostgreSQL counted its tables again or wrote a checkpoint during the run. On request it measures how long PostgreSQL plans each
  statement (`--planning`), or keeps the plans that it used (`--plans`) or what the server's thread was doing (`--profile`, read with `node bench/profile.ts`). All of these cost a little time, so runs with them are not compared with runs without.
- **At the end, the same check as in the chaos run** looks for violations in the database. The tool also compares what each person was told with what the database holds. Somebody who heard "sold out" although an earlier
  request of theirs had made a booking is a violation (I3). Berths taken for people who never got any answer are counted: nobody made a mistake, but those berths stay blocked until the hold ends.

**What it does not show.** A connection is used again by the next user, and a new one is opened only if none is free. Real users would each open their own, over slow and lossy networks.
And the tool takes processor time that the server could use.

## Akshay's reasoning

Not given yet.

## What would change my mind

The tool sends late at a rate that the server still handles, or its numbers cannot be explained by what the server and the database measured themselves.
