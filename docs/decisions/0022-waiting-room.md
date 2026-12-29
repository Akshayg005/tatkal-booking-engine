# 0022: In the rush, a waiting room lets people in by number

- **Date:** 2026-12-29
- **Gate:** 4
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

100,000 people ask for 576 berths within a minute. If all of them go to the database at once, everybody waits longer and longer, until the limits
end most requests and the work done for them was for nothing. Who gets in, and what do the others hear?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Load shedding: when too much is going on, answer "busy" at once | Almost nothing | Whoever happens to ask at a good moment gets in. People press again and again, which makes the load worse | Share of "busy" answers; requests per user |
| A rate limit for each client | Counters for each client | It does not help here: 100,000 different people with one request each are all within their limit. Without sign-in we cannot tell clients apart either (SEC-015) | Requests stopped |
| A waiting room: everybody gets a number, and numbers are let in at the speed that the database can handle | A number to give out and one to compare with, and clients that ask again | If numbers are let in too fast, it protects nothing, and if too slowly, berths stay unsold while people wait | Answer times of those let in; time until the last berth is held |

## Decision

A waiting room, with load shedding behind it for whatever still goes wrong. A rate limit per user comes with sign-in (Gate 6, SEC-018).

What happens to `POST /bookings`, in this order:

1. **Sold out a moment ago?** Then the answer is `sold_out` at once, without a number (0023).
2. **Your turn?** Every request gets the next number. A door number rises at a fixed rate, but stays only just ahead of the last number given out. So
   when nobody waits, everybody walks straight in. `202` with the status `queued` tells the others how many are ahead, when to ask again, and gives them a ticket.
3. **Asking again** is the same request, with the same key and the ticket in the header `queue-ticket`. If the door number has reached it, the request goes on.
4. **Too many of those let in are still busy?** Then the answer is `503` with `busy` and `retry-after`, and the ticket stays good. The door stops while this lasts.

- **Fairness:** first come, first served, by the moment the request reached the server. Asking more often does not help. A turn stays open for a minute after it has
  come, so that nobody can collect numbers now and use them all later. Then a new number is needed.
- **The ticket is signed** and belongs to one key, so it can be neither made up nor shared. The server remembers no people, only two numbers. 100,000 people
  waiting cost it nothing.
- **After a restart** the numbers go on where they were. Once a second, the server saves the door number, and a last number that is higher than any it may give out within the
  next second. So tickets stay good and keep their order, and at most a second of progress is lost.
- **If the database is away for a moment,** the door stops, and people keep waiting instead of failing.
- **Only holds go through the room.** Payments, cancelling, reading and `/health` do not, and have database connections of their own (0024).
- The rate comes from the saturation curve: clearly below the point where answers get slow.

**The price:** a client has to understand `queued` and ask again. And one person can still take many numbers with many keys, until there is sign-in.

## Akshay's reasoning

Not given yet.

## What would change my mind

The curve shows that the database handles the whole rush in time without a door, once "sold out" is answered from memory. Then shedding alone would be simpler.
Or the best rate changes so much from moment to moment that a fixed one leaves berths unsold. Then the door would have to follow the measured answer times.
