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
| Our own, with Node's built-in `http` | We write and test it, about 300 lines | A mistake in it looks like a result about the server | Its own delay: how late it sends compared with the plan |
| k6: a program of its own, users written in JavaScript | One more program to install and pin. Every user who is waiting takes up a "virtual user" with an own JavaScript engine | With tens of thousands of people waiting at once, it needs more memory than the laptop has. Then it starts fewer users than planned | Memory per waiting user; iterations it dropped |
| autocannon: a package that repeats requests over a number of connections | One package, only for measuring | It has no users who come back later, so the waiting room cannot be measured with it | Requests per second on one address |

## Decision

Our own, `bench/rush.ts`. A user who waits is one small object and one timer, so 100,000 of them fit into one process.

- **Times count from the plan.** An answer time starts when the request should have been sent, not when it was. The tool also reports how late it
  was itself. If more than 1 in 100 requests was sent more than 50 ms late, the run does not count, because then the tool was the bottleneck.
- **It is tested against a server with known delays:** one that stops answering for a second must show up as a second in the slowest answers.
- **The arrivals:** a third of the users in the first ten seconds, and the others evenly over the rest of the minute. For the saturation curve, a
  steady rate that rises from run to run.
- **The train:** one, with 576 berths in one class and ten stops, so that nearly everybody comes in vain, as in a real rush.
- **Everything runs in containers on one network of their own,** with fixed shares of the processor. Otherwise every request would go through the program with
  which Docker Desktop passes on ports from Windows, and we would measure that. The database is a new one each time.
- **At the end, the same check as in the chaos run** looks for violations in the database.

**What it does not show.** The users share some hundred connections that stay open. Real users would each open their own, over slow and lossy networks.
And the tool takes processor time that the server could use.

## Akshay's reasoning

Not given yet.

## What would change my mind

The tool sends late at a rate that the server still handles, or its numbers cannot be explained by what the server and the database measured themselves.
