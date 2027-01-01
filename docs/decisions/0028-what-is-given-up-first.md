# 0028: When there is too much to do, the least important work is given up first

- **Date:** 2027-01-01
- **Gate:** 5
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it. Nothing of this is built yet

## Question

A server is gone, or the database is slow, and there is more to do than can be done. What stops first, what never stops, and how long does each part of the system wait for the next one?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Everybody is treated alike: whoever finds a connection is served | Nothing | A flood of searches keeps payments out. People have paid, their holds end, and all of it has to be refunded | Late payments that had to be refunded in an overload |
| A fixed share for each kind of work, and a fixed order in which kinds are switched off | Connections that stand idle on quiet days. The order has to be decided, and tested | The share is wrong for some day: one kind waits although there is room | Answer times and "busy" answers for each kind, at twice the load that the system can serve |
| A limit that follows the measured answer times | The most code, and hard to predict | It swings: too much, too little, too much. Hard to repeat in a test | The same, and how long it takes to settle |

## Decision

A fixed share and a fixed order. The shares are there already: each kind of work has its own database connections (0024). What is new is the order.

| Given up | Work | What people see instead |
|---|---|---|
| First | Showing exactly how many berths are free, once that exists | The last known number, with its age |
| 2nd | New places on a waitlist | `busy`, and their turn stays open (0022) |
| 3rd | New holds | `queued`: the door slows down to a tenth (0022), with several servers each one its own part (0025), and nobody loses their place |
| 4th | Reading and cancelling one's own booking | `busy`, and the same request can be sent again |
| Never | Payment messages, refunds, ending holds | They may take longer, but they are not refused as long as the database answers. Behind a balancer, payment messages need their own share of each server: a queue in front of a full server serves first come, first served, and a crowd that only hears `queued` would keep them out |

**Why this order:** whoever has paid comes before whoever wants to pay. And ending holds is what makes berths free again, so an overload that stops it makes itself worse.

### Every wait is shorter than the one around it

Otherwise the outer one gives up first, and the work inside goes on for nobody.

| Wait | Today | With several servers |
|---|---|---|
| Client, and our load tool | its own choice | longer than everything below together: waiting in the balancer, connecting, the answer, and one more try |
| Balancer: waiting in front of a full server | does not exist | has to be set, or it is as long as the time for connecting. Then the balancer answers 503 |
| Balancer: connecting to a server | does not exist | has to be set, or there is no limit |
| Balancer for an answer | does not exist | has to be set, or there is no limit. Longer than the longest answer of the server |
| Server for a complete request | 10 s | the same |
| A sale, with all its tries | no new step after 2.9 s, for joining a line after 1.9 s. Every answer within 5 s | the same |
| Waiting for a free connection | 0.5 s, for payments and `/health` 2 s | the same |
| One statement | 1 s for sales and for the memory of "sold out", 0.5 s for the numbers of the waiting room, else 2 s | the same |
| Waiting for somebody else's change | 0.2 s for sales | the same |
| Shutting down: the server, then Compose | 8 s, 10 s | both longer, because the balancer has to notice first (0026) |

### Repeats

- **The client repeats,** with the same key, after the pause that the answer names. The server makes these pauses different for everybody, and longer when the line is long (0022): when all heard the same pause, a second crowd came after it. Without an answer, after a pause that grows, and that is a little random, so that a thousand clients do not come back in the same moment.
- **After "sold out", once more:** whoever sent a copy that got no answer asks again after 5 seconds, with the same key (0026).
- **The balancer repeats once,** and only if no server ever took the request. If two parts of a system both repeat three times, one press of a button becomes nine requests, just when there is too much to do.
- **"Sold out" from memory** (0023) and `queued` cost almost nothing, so they are given to the last. They keep the crowd away from the database, but not from the server: with about 2,600 requests a second, most of them `queued`, its one core was full (0025). If that is too much even for three servers, the pauses have to grow before anything in this list is given up. Each server learns "sold out" for itself, so three servers ask the database three times as often. That is up to three
  searches a second for one journey, and it has to be measured with many journeys.

## Akshay's reasoning

Not given yet.

## What would change my mind

At twice the load, payments still wait for more than a second, although they have their own connections. Then the shares have to be smaller, or the database needs an order of its own.
Or people who want to cancel are refused so often that berths stay blocked. Then cancelling belongs above new holds by a wider margin, with connections of its own.
