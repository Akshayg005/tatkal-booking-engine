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
2. **Your turn?** Every request gets the next number. A door number rises at a fixed rate, but never beyond the last number given out. When nobody waits, everybody walks straight
   in, up to a tenth of a second's worth of people at once. `202` with the status `queued` tells the others how many are ahead, when to ask again, and gives them a ticket.
3. **Asking again** is the same request, with the same key and the ticket in the header `queue-ticket`. If the door number has reached it, the request goes on.
4. **Too many of those let in are still busy?** Then the answer is `503` with `busy` and `retry-after`, and the ticket stays good. The door stops while this lasts.
   Somebody new hears `queued` meanwhile, not `busy`.

**Every answer carries the ticket,** in the header `queue-ticket`, from the moment a request has a number: also `201`, `409`, `422`, `500` and `503`, and also for somebody who walked straight in. Otherwise whoever
walks straight in and then hears `busy` would come back without a number, and end up behind everybody who came later. Only a request that is refused as wrong (`400`) has no number and no ticket.

- **Fairness:** first come, first served, by the moment the request reached the server. Asking more often does not help. A turn stays open for a minute after it has
  come, so that nobody can collect numbers now and use them all later. Then a new number is needed.
- **One room for all trains.** What it protects is the database, and all trains share that. So somebody who wants a quiet train waits behind the crowd of the popular one. That should
  not last: the popular train is full within seconds, and then its crowd hears "sold out" without taking up the database. It is measured: some of the simulated users
  want another train, and their wait is reported separately. If it is long, every train run gets a door of its own.
- **A repeat after a lost answer** should carry the ticket again, and then goes straight on for as long as the turn is open. If the ticket is gone or its minute is over, the repeat gets
  a new number and hears `queued`. If the lost answer was the very first one, the buyer never had a ticket, so it costs them their place in line, but never a second booking. When its turn comes, it gets the booking it already has, never a second one (I3). Meanwhile the hold runs on, and may be over by
  then. The buyer then hears `expired`.
- **The ticket is signed,** with a secret that has its own setting and its own purpose in the signature, like those for payments and jobs (0017). It holds the number and the time it was given
  out, and the signature covers the key as well. So it can be neither made up nor shared, and it says nothing about the booking. The server remembers no people, only a few numbers. 100,000 people
  waiting cost it nothing. A ticket that is wrong or too old counts as none: a new number at the end of the line, not an error.
- **After a restart** the numbers go on where they were. Once a second, the server saves the door number, the last number given out, and a higher one that it will not pass until the
  next save. So tickets stay good and keep their order, and at most a second of progress is lost.
- **If the database is away for a moment,** the door stops, and people keep waiting instead of failing.
- **Only holds go through the room.** Payments, cancelling, reading and `/health` do not, and have database connections of their own (0024).
- The rate comes from the saturation curve: clearly below the point where answers get slow. Whoever wants the waitlist goes through the room as well, and joining a line costs the database more than
  being told "sold out". So the rate comes from a curve with people who wait. Until that is measured, it is 100 people a second, a starting point (`QUEUE_PER_SECOND`).

### Details that the tests hold on to

- **When a turn is over.** The server keeps its door number of each of the last 60 seconds. A turn is over if the door had passed the number 60 seconds ago. Only seconds in which the door was
  open count, because a door that stops for longer than a minute would otherwise cost everybody the turn they could not use.
- **No ticket lasts longer than an hour,** whatever the door does. Otherwise a door that keeps stopping would keep a turn open for ever. 100,000 people at 100 a second need 17 minutes, so an hour leaves
  plenty. A line of more than 360,000 people would need a higher rate, or a longer limit.
- **No number before the saved ones are read.** A server that starts while the database is away would begin at 0 again, and give the numbers of old tickets to new people. So until then everybody hears
  `busy`, and tickets stay good.
- **No number that is not saved as taken.** The server saves a reserve first: what the door lets in within a second, or twice what the last moments used, whichever is more. When half of it is
  used, it saves the next one. If many people come in the same millisecond, the last of them wait for that save, which takes a few milliseconds, instead of hearing `busy`.
- **A number above the last one given out counts as no ticket,** however well it is signed. With one server, no real ticket has such a number: after a start, the server counts on from the saved reserve, and
  nothing above that was ever given out. That also holds if a save fails after the database has written it, because the server gives out only numbers from a reserve whose save it saw succeed, and the saved
  one can only be higher. Believing such a number would let one forged ticket move the end of the line so far away that the door never gets there (SEC-046). After an older backup of the database is put back, real tickets may be above the
  restored numbers. Their owners get a new number at the end and lose their place, but nobody waits for ever.
- **The unused reserve is skipped** after a start. The server cannot know which of these numbers were given out in the last second before it stopped, so somebody new gets a number behind all of them. But
  when the door reaches the last number that is known to be given out, it jumps over the rest. Otherwise a rest of 1,000 would keep the first buyer waiting for ten seconds although nobody is there. Those who did
  come in that last second may then all go on at once. If that is too many, the door stops, and they hear `busy` and keep their turn. If nobody known is waiting, the jump happens while the server starts, so
  the first buyer never hears `queued` for nothing.
- **Skipped numbers are nobody,** so they do not count in `ahead` and `askAgainInSeconds`. Otherwise the first new buyer after a crash would stay away far longer than the real line takes, and people who came later would get in first.
- **The reserve shrinks when it is quiet.** The saved numbers cannot go down, so the server's own numbers go up instead: when nobody waits and the reserve is more than four seconds' worth, the last number and
  the door move up together until one second's worth is left. While people wait it cannot shrink, because the numbers in between would then stand in their line.
- **Whoever hears `busy` keeps their turn.** Joining a waitlist does not stop the door, so without this, somebody could hear `busy` for a minute, lose the turn and start again at the end, through no
  fault of their own. So the ticket on a `busy` answer starts the minute anew: it has the number at which the door is now, and the time of the first ticket. So it still ends after an hour, and it is given only
  with `busy`, or a turn could be kept open by asking again and again. If many keep trying, their searches for a berth fill the connections for sales, and that stops the door.
- **The saved numbers only go up.** `booking_app` has no right to lower them or to remove them.
- **A database connection of its own** saves the numbers, with a limit of half a second. So a save that hangs cannot make `/health` fail, and a slow `/health` cannot use up the reserve.
- **What stops the door:** as many sales waiting for a connection as there are connections for sales. People who join a waitlist do not stop it: one slow line would then stop the sales of all trains.
  If too many of them come, they hear `busy` and keep their ticket.

### If the numbers are ever wrong

`booking_app` can only raise the numbers, so whoever gets hold of its password could write huge ones, and the door would never get there. Only the owner of the tables can lower them. Stop the server first,
because it keeps the numbers in memory and would write them again. Before the last step, set a new `QUEUE_SECRET` in `compose.yaml`, for example from
`node -p "crypto.randomUUID()"`. Then every ticket from before counts as none, and if the secret had leaked, nobody can sign tickets with it any more:

```sh
docker compose stop app
docker compose exec db psql -U booking -d booking -c "ALTER TABLE waiting_room DISABLE TRIGGER only_upwards; UPDATE waiting_room SET door = 0, given = 0, reserved = 0; ALTER TABLE waiting_room ENABLE TRIGGER only_upwards;"
docker compose up --detach app
```

The line begins anew (tried with the whole system on 2026-12-30). Everybody who was waiting gets a new number. No booking is touched.

### Known limits

- **After a crash in a sudden crowd,** everybody from the last second may come in at once and without an order among themselves. In one attack, that was about 2,100 of 3,000 people. All of them were served,
  the last one 47 seconds after the start, and many heard `busy` in between. That is the price of not saving every single number.
- **Two crashes within one line:** the second start no longer knows which numbers the first one skipped. They count as people then, and the door needs time to walk past them: a second for every `QUEUE_PER_SECOND` of them.
- **People who never come back** still use up their turn. It costs little: at 100 people a second, all 576 berths were held after 6.4 seconds if everybody comes back, after 11.7 seconds if half of them
  are gone, and after 57 seconds if 90% are gone. These numbers come from a simulation in invented time, in which a sale costs nothing.
- **A clock that is set** more than an hour forward or back makes every ticket too old or too new, and costs everybody in line their place.
- **`ahead` is public** on purpose (SEC-047): a buyer wants to know how long it will take. It also tells anybody who sends one request how many people are waiting.

**A limit of one server.** Two servers at once, as after a crash with an overlapping start, or as planned for Gate 5, would each count for themselves and give out the same numbers, and take the higher numbers of the other one for none. That breaks the order
of the line, but none of the promises I1 to I6: the room only decides when somebody may ask. Gate 5 has to solve it.

**The price:** a client has to understand `queued` and ask again. And one person can still take many numbers with many keys, until there is sign-in.

## Akshay's reasoning

Not given yet.

## What would change my mind

The curve shows that the database handles the whole rush in time without a door, once "sold out" is answered from memory. Then shedding alone would be simpler.
Or the best rate changes so much from moment to moment that a fixed one leaves berths unsold. Then the door would have to follow the measured answer times.
