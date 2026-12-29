# 0014: After a lost race, the server tries a random free berth for up to one second

- **Date:** 2026-12-27
- **Gate:** 2
- **Status:** accepted

## Question

A buyer loses the race for a berth, but other berths are free. Who tries again, which berth is next, and when do we stop?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| The buyer tries again | Nothing to build | In the rush nearly everybody gets "try again" while berths are free, and each new try is a new request | Refusals while berths are free |
| The server tries the first free berth again | A few lines | All losers move on to the same next berth and clash again. With 20 buyers, the last one may lose 19 times | Lost tries per booking |
| The server tries a random free berth | A few lines | Berths fill up in a less tidy order, which can leave gaps that fit nobody | Lost tries per booking; berths sold per train |

## Decision

The server tries again, with a random one of the free berths. The first try still takes the first free berth, so a quiet
train fills up in order, and only buyers who really clash are spread out.

- **No waiting in between.** A loser has already waited for the winner to finish, so the picture is new.
- **It stops after one second.** No new try starts later than that. The buyer then gets 409 `just_sold` and may try again. But if
  the faster buyer was a copy of the same request, the answer is that copy's booking (0015).
- **"Sold out" is the truth.** Every try looks again, so a buyer who loses the last berth hears `sold_out`, not "try again", unless the
  second is over.

## Akshay's reasoning

> Fewer repeated clashes

Buyers who lose a race and spread out over the free berths seldom pick the same one again. The price is a less tidy train, where
gaps can be left that fit nobody.

## What would change my mind

Trains end up with clearly fewer berths sold than with the tidy order, or buyers still reach the limit of one second in the
Gate 4 rush.
