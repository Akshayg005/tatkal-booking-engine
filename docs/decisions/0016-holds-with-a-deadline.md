# 0016: A hold is a booking with a deadline of five minutes, and a worker ends it

- **Date:** 2026-12-29
- **Gate:** 3
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

From now on a buyer has to pay. The berth is kept for them meanwhile, but not for ever. How long does a hold last, and what ends it,
so that it either expires or becomes a booking, exactly once (I2)?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| The deadline is stored with the hold, and a worker ends holds that are over | A second program that must keep running | If the worker stops, berths stay blocked. No berth is sold wrongly | Time between the deadline and the berth being free |
| A timer in the server for every hold | A few lines | A restart forgets every timer, and those berths are blocked for good | Holds left over after a restart |
| Redis with keys that delete themselves | A second database to run, back up and keep in step | The hold ends in one place and not in the other | Holds on which the two disagree |

| Length | Good | Bad |
|---|---|---|
| 2 minutes | An abandoned berth is back quickly | Many slow payments arrive too late and are refunded |
| 5 minutes | Most buyers can finish a payment | An abandoned berth is lost to others for 5 minutes of the rush |
| 10 minutes | Hardly any late payments | One buyer who never pays blocks a berth for most of the rush |

## Decision

The deadline is stored, and a hold lasts five minutes. Nothing has been measured yet, so the length is one setting.

- **One row, from hold to booking.** The table `bookings` gets a status, so the rule against double sales (0009) covers holds and
  bookings alike. The id and the key (0015) stay the same.
- **The database's clock decides.** Confirming needs "held, and before the deadline". Expiring needs "held, and after the deadline".
  Both change the same row, so PostgreSQL lets only one of them through. Whether the worker is late makes no difference.
- **What counts is the moment in which the payment gets its turn at the booking,** not the moment in which it was sent. A payment may have to wait
  while somebody else changes the same booking, for 2 seconds at most. If the deadline passes meanwhile, the payment is late and is
  refunded (I6). The database looks at the real clock after all waiting is over, so a transaction left open cannot stretch a hold.
- **After the deadline a hold can only expire.** It cannot be cancelled any more either, because the buyer has already seen `expired`.
- **A trigger allows only these steps,** whichever program asks: `waiting` to `held` or `cancelled`, `held` to `confirmed`,
  `expired` or `cancelled`, and `confirmed` to `cancelled`. The database also works out the price, and refuses a hold of more than an hour.
- **The worker looks once a second.** Until then the berth stays blocked, but the buyer already sees `expired`.

`POST /bookings` stays, but now it makes a hold: 201 with the status `held`, the price and the deadline. Only a payment confirms it
(0017). A repeat with the same key gives the same row in whatever state it is by then, also `expired`. Bookings from before this
gate count as confirmed, without a payment.

## Akshay's reasoning

Not given yet.

## What would change my mind

In the Gate 4 rush, many payments arrive just after the deadline (too short), or many berths are held to the end and never paid (too
long).
