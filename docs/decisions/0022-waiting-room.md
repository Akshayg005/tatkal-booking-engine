# 0022: In the rush, a waiting room lets people in by number

- **Date:** 2026-12-29, changed on 2026-12-31 (the door goes on slowly while the sales are busy, and people come back at different times) and on 2027-01-01 (80 people a second instead of 100)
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

1. **Sold out a moment ago?** Then the answer is `sold_out` at once, without a number (0023). Whoever hears it while standing in line gives up their number.
2. **Your turn?** Every request gets the next number. A door number rises at a fixed rate, but never beyond the last number given out. When nobody waits, everybody walks straight
   in, up to a tenth of a second's worth of people at once. `202` with the status `queued` tells the others how many are ahead, when to ask again, and gives them a ticket.
3. **Asking again** is the same request, with the same key and the ticket in the header `queue-ticket`. If the door number has reached it, the request goes on.
4. **Too many of those let in are still busy?** Then the answer is `503` with `busy` and `retry-after`, and the ticket stays good. The door goes on at a tenth of its speed while this lasts.
   Somebody new hears `queued` meanwhile, not `busy`.

**Every answer carries the ticket,** in the header `queue-ticket`, from the moment a request has a number: also `201`, `409`, `422`, `500` and `503`, and also for somebody who walked straight in. Otherwise whoever
walks straight in and then hears `busy` would come back without a number, and end up behind everybody who came later. Only a request that is refused as wrong (`400`) or answered from memory (`409` with `sold_out`, 0023) gets no ticket, and neither does somebody new who hears `busy` before they have a number.

- **Fairness:** first come, first served, by the moment the request reached the server. Asking more often does not help. A turn stays open for a minute and a half after it has
  come, so that nobody can collect numbers now and use them all later. Then a new number is needed.
- **One room for all trains.** What it protects is the database, and all trains share that. So somebody who wants a quiet train waits behind the crowd of the popular one. That should
  not last: the popular train is full within seconds, and then its crowd hears "sold out" without taking up the database. It is measured: some of the simulated users
  want another train, and their wait is reported separately. In the first rush it was as long as for everybody else. The door now skips empty numbers (see below). That ends the waiting behind nobody, but **not the waiting behind the crowd**:
  whoever wants the quiet train still stands behind those who want the waitlist of the popular one. A line for each train run, all sharing one speed, would end that too. It can still be added, and Gate 5 has to rebuild the numbers anyway. Whether the
  crowd of one train may make everybody else wait is for Akshay to decide.
- **A repeat after a lost answer** should carry the ticket again, and then goes straight on for as long as the turn is open. If the ticket is gone or its turn is over, the repeat gets
  a new number and hears `queued`. If the lost answer was the very first one, the buyer never had a ticket, so it costs them their place in line, but never a second booking. When its turn comes, it gets the booking it already has, never a second one (I3). Meanwhile the hold runs on, and may be over by
  then. The buyer then hears `expired`.
- **The ticket is signed,** with a secret that has its own setting and its own purpose in the signature, like those for payments and jobs (0017). It holds the number and the time it was given
  out, and the signature covers the key as well. So it can be neither made up nor shared, and it says nothing about the booking. The server remembers no people, only a few numbers, and one bit for each number
  in line that has become empty. 100,000 people waiting cost it a few kilobytes. A ticket that is wrong or too old counts as none: a new number at the end of the line, not an error.
- **After a restart** the numbers go on where they were. Once a second, the server saves the door number, the last number given out, a higher one that it will not pass until the
  next save, and for how many seconds the door has been open so far. So tickets stay good and keep their order, and at most a second of progress is lost.
- **If the database is away for a moment,** the door stops, and people keep waiting instead of failing.
- **Only holds go through the room.** Payments, cancelling, reading and `/health` do not, and have database connections of their own (0024).
- The rate comes from the saturation curve: clearly below the point where answers get slow. Whoever wants the waitlist goes through the room as well, and joining a line costs the database more than
  being told "sold out". So the rate comes from runs with people who wait. It is 80 people a second (`QUEUE_PER_SECOND`), and provisional: see "How fast the door is".

### Details that the tests hold on to

- **When a turn is over.** The server keeps its door number of each of the last 90 seconds. A turn is over if the door had passed the number 90 seconds ago. Only seconds in which the door was
  open count, because a door that stops for longer than that would otherwise cost everybody the turn they could not use. When nobody comes for a while, the door stands still, and the turn of whoever came last stays open for that much longer.
- **No ticket lasts longer than an hour,** whatever the door does. Otherwise a door that keeps stopping would keep a turn open for ever. 100,000 people at 80 a second need 21 minutes, so an hour leaves
  plenty. A line of more than 288,000 people would need a higher rate, or a longer limit.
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
  come in that last second may then all go on at once. If that is too many, they hear `busy` and keep their turn. If nobody known is waiting, the jump happens while the server starts, so
  the first buyer never hears `queued` for nothing.
- **Empty numbers cost no time.** A popular train is full within seconds, and tens of thousands have a number by then. They hear "sold out" the next time they ask, and leave. If the door walked past their numbers at its
  usual speed, everybody behind them would wait for minutes behind nobody. So whoever hears `sold_out` from memory and shows a good ticket empties the number on it, and the door skips it without using up its speed.
  - Only the owner of a ticket can do that, because the signature covers the key, and only while the number is in line. A turn that has come stays open for its time.
  - An emptied ticket counts as none, also after the door has passed its number. Otherwise somebody could take thousands of numbers, empty them all to speed up the door, and then use them as thousands of open turns.
    Whoever asks again with it gets a new number at the end of the line, unless the answer is "sold out" once more.
  - Empty numbers do not count in `ahead` and `askAgainInSeconds`.
  - The marks are only in memory. After a restart, the door walks past these numbers at its usual speed. Nobody loses a place through that. Whoever has not left yet can still empty a number from before the restart.
  - A renewed turn (see "Whoever hears `busy`") has no number, so it can neither empty one nor stand in line with it.
- **Skipped numbers are nobody,** so they do not count in `ahead` and `askAgainInSeconds`. Otherwise the first new buyer after a crash would stay away far longer than the real line takes, and people who came later would get in first.
- **The reserve shrinks when it is quiet.** The saved numbers cannot go down, so the server's own numbers go up instead: when nobody waits and the reserve is more than four seconds' worth, the last number and
  the door move up together until one second's worth is left. While people wait it cannot shrink, because the numbers in between would then stand in their line.
- **Whoever hears `busy` keeps their turn.** Joining a waitlist does not slow the door down, so without this, somebody could hear `busy` until the turn is over, lose it and start again at the end, through no
  fault of their own. So a `busy` answer in somebody's turn carries a ticket of another kind: a **renewed turn**. It is good for 90 more open seconds, and has the time of the first ticket, so it still ends after an hour. It is given
  only with `busy`, or a turn could be kept open by asking again and again. If many keep trying, their searches for a berth fill the connections for sales, and that slows the door down. "Busy" from the look before the door (0023) keeps a turn in the same way.
  - **It counts open seconds, and not numbers.** The server counts the seconds in which its door was open, and saves that count with its numbers. A renewed turn says at which open second it was given. It is signed as a kind of its own, so it can never pass for
    a number in line, or a number for it. When it is over, it counts as no ticket.
  - **Not a number, as in the first versions.** They gave the renewed ticket the number at which the door was. But a number says when only as long as the door moves, and it can mean somebody. So the turn was lost when nobody new came
    for a minute, when a second crash put the door back, and when the person at whose number the door had stopped left the line. Each repair led to the next gap. Now nothing that happens in line can touch a renewed turn.
  - **After a crash,** the saved count is about a second behind the renewed turns that were given out, or a little more if a save was slow. That makes a turn a little longer, never shorter. The count is saved within about a second of each renewal, and otherwise only together
    with the numbers, because a quiet server should not write once a second for ever. So every crash after a quiet time makes a renewed turn longer, by the time since the last save. The same holds for every other turn: a server that has just started
    does not know how long ago the door passed a number. In invented time, a turn of 60 seconds (its length then) was good for 63 seconds with one crash, 94 with two and 112 with five. The hour ends both.
- **The saved numbers only go up.** `booking_app` has no right to lower them or to remove them.
- **A database connection of its own** saves the numbers, with a limit of half a second. So a save that hangs cannot make `/health` fail, and a slow `/health` cannot use up the reserve.
- **What slows the door down:** as many sales waiting for a connection as there are connections for sales. Then it goes on at a tenth of its speed, and nobody walks straight in. People who join a waitlist do not count: one slow line would then slow down the sales of all trains.
  - **Why it does not stop,** as it did at first: whoever keeps the sales busy could then shut out everybody else for up to an hour (SEC-049). One key alone can no longer do that (0023), but many keys can.
  - **What it costs:** when too much is going on already, up to a tenth more comes in. Nobody waits longer than half a second for a connection, and at most 50 people wait. Whoever does not fit in hears `busy` and keeps their turn. What it does to the target of 0.5 seconds has not been measured yet.
    What it does to newcomers while one client repeats bookings that it already has (a door of 100 a second, five newcomers a second, all of them got their berth):

    | The one client | Newcomers wait, half / longest |
    |---|---|
    | nothing | 11 ms / 51 ms |
    | 1 key over 24 connections | 14 ms / 63 ms |
    | 24 keys, a connection each | 300 ms / 372 ms |
    | 60 keys, a connection each | 1.4 s / 5.7 s |

    With so few newcomers, no line formed in front of the slow door. In a rush, one would. The times are rough: the laptop was doing other work beside this (2026-12-31).
  - **Time counts for as much as the door moves.** A second in which the door is slow counts as a tenth of an open second. So a turn lasts longer while the sales are busy, up to fifteen minutes instead of the
    full hour as before. Only whoever hears `busy` can renew it until the hour ends.
  - **After a crash, the jump over numbers that nobody has waits** until the sales are not busy. Those who came in the last second before the crash may have some of these numbers, and would all come at once.
  If too many of them come, they hear `busy` and keep their ticket.

### When to come back

Whoever is in line hears `askAgainInSeconds`. At first that was the time until their turn, and at most 30 seconds. In the first big rushes, that brought a second crowd:

- **What was measured** (100,000 people in a minute, a third of them in the first ten seconds, 30% want the waitlist, seed 1, one laptop, 2026-12-31): nearly everybody in line heard "30 seconds". So the people of the first ten seconds came back together, on top of
  the new ones: about 5,000 requests a second from second 32 on, where the opening itself had brought 3,500. At its busiest, the server used a whole processor core, and its one thread cannot use more. With a door of 200, 1,598 requests got no answer within 10 seconds. With a door of 100, it was 86,164, over about 45 seconds. That run does not count, because the
  load tool could not keep up either. Nobody lost anything, and everybody got a final answer in the end, but the answers were far too slow.
- **Now:** the time until their turn, or a random pause if that is shorter. The random one lies between a third of the longest pause and all of it. The longest is 45 seconds, and grows from 30,000 people in line on, up to 60 seconds at 40,000. So up to there, all people in line together ask about 1,000 times
  a second. Whoever is near the front still comes back when their turn is due.
- **What moves with it.** Nobody may lose a place or a turn by doing what they were told. If everybody in front leaves, a turn comes much earlier than the server could know. So a turn stays open for longer than the longest pause: 90 open seconds instead of 60, which leaves 30 for whoever is slow. The memory
  watches a journey for 70 seconds after the last question instead of 40 (0023).
- **The price:** some hear "sold out" later, the last one by 17 seconds in the model below. And whoever collects turns can collect them for half as long again (SEC-049).

The ways were compared in a model in invented time, with the real waiting room and the people of the load tool. Its waves match the measured ones (9,531 requests in seconds 32 and 33 with a door of 200, measured 9,469), but in it an answer takes no time, and nobody hears `busy`. A door of 100, 1% want a quiet train:

| Longest pause | 30% want the waitlist: most requests a second from second 30 to 89 | Requests a person | Last "sold out" heard after | Last final answer | Everybody wants the waitlist: most requests a second after the opening |
|---|---|---|---|---|---|
| 30 s, the same for all (before) | 4,830 | 3.1 | 120 s | second 334 | 4,854 |
| 10 to 30 s | 3,801 | 3.9 | 118 s | second 333 | 5,496 |
| 15 to 45 s | 3,057 | 3.2 | 132 s | second 339 | 3,930 |
| grows with the line from the start, up to 60 s | 2,462 | 4.2 | 130 s | second 343 | not computed |
| **15 to 45 s, growing to 20 to 60 s** (the code as it is now) | 2,828 | 3.1 | 137 s | second 340 | 3,078 |
| 15 to 45 s, growing to 30 to 90 s | 2,771 | 3.1 | 135 s | second 340 | 2,895 |

- The opening itself brings 3,502 a second. No later second should bring more, whatever people want.
- **10 to 30 seconds** is not enough, and people ask more often.
- **Growing from the start** makes the opening worse: while the line is still short, people come back after a few seconds, and the first ten seconds then have up to 4,769 requests a second.
- **15 to 45 seconds** would do for the rush that we measure. With a line of 90,000, it would not.
- **Up to 90 seconds** gains little, and a turn would have to stay open for two minutes.

In the model nobody came too late for their turn, in any of these ways. On the real server, the second crowd is gone: see the next part.

**A save that fails in a crowd.** In the rush with a door of 100, saving the numbers failed once, because no answer had come for a second. When that was, the files do not say. A test showed that the database need not be slow for that: if the server's own thread is busy for over a second in one go, the time
limit ends the save before the thread reads the answer. The door then stood still for about 0.13 seconds, because the next save follows at once. So nothing was changed there.

### How fast the door is

**80 people a second, provisional.** Before this it was 100, a starting point. Measured on 2026-12-31 and 2027-01-01 with 100,000 people in a minute, 30% of them asking for the waitlist and 1% for a quiet train, with the crowd, the server
and the database on one laptop. Only runs in which the load tool kept up are in this table. [BENCHMARKS.md](../BENCHMARKS.md) has every run, with those that do not count.

| Door | Runs that count | Of those let in, 99% answered within | The last person heard their final answer after | Wait for the quiet train, half / 99% | Most requests a second, in the opening / after it |
|---|---|---|---|---|---|
| 100 | 2 | 509 and 575 ms | 348 and 352 s | 172 and 173 s / 286 and 289 s | 3,572 / 2,913 |
| **80** | 3 | 400, 463 and 506 ms | 426, 430 and 434 s | 210 to 225 s / 364 to 373 s | 3,544 / 2,986 |

- **Why not 100.** It missed the target of 0.5 seconds (0006) both times. Nearly everybody who is let in joins the line for a berth, and that line serves one person at a time. At 100 a second it has little left for a bad moment.
- **80 is better, but not safe.** It kept the target in two of three runs, and missed it by 6 ms in the third. In that run, the slow answers were spread over the whole rush, mostly in seconds in which the laptop was busier than usual.
- **The price:** the last answer comes about 80 seconds later, and half of those who want the quiet train wait about 40 to 50 seconds longer. So 80 is a trade: a faster answer once it is your turn, for a longer wait until then.
- **A steady crowd would allow more.** With a line that is always there, but without an opening rush, 150 people a second kept the target in three of three runs, and 200 in one of three. The rush is harder, so it decides.
- **The open end of the curve.** Without a door, this laptop answered 99 of 100 within half a second up to 400 people a second, but not at 500. There the database used both of its cores all the time in two of three runs.

### If the numbers are ever wrong

`booking_app` can only raise the numbers, so whoever gets hold of its password could write huge ones, and the door would never get there. Only the owner of the tables can lower them. Stop the server first,
because it keeps the numbers in memory and would write them again. Before the last step, set a new `QUEUE_SECRET` in `compose.yaml`, for example from
`node -p "crypto.randomUUID()"`. Then every ticket from before counts as none, and if the secret had leaked, nobody can sign tickets with it any more:

```sh
docker compose stop app
docker compose exec db psql -U booking -d booking -c "ALTER TABLE waiting_room DISABLE TRIGGER only_upwards; UPDATE waiting_room SET door = 0, given = 0, reserved = 0, open_seconds = 0; ALTER TABLE waiting_room ENABLE TRIGGER only_upwards;"
docker compose up --detach app
```

The line begins anew (tried with the whole system on 2026-12-30). Everybody who was waiting gets a new number. No booking is touched.

### Known limits

- **After a crash in a sudden crowd,** everybody from the last second may come in at once and without an order among themselves. In one attack, that was about 2,100 of 3,000 people. All of them were served,
  the last one 47 seconds after the start, and many heard `busy` in between. That is the price of not saving every single number.
- **Two crashes within one line:** the second start no longer knows which numbers the first one skipped. They count as people then, and the door needs time to walk past them: a second for every `QUEUE_PER_SECOND` of them.
- **One client can take tens of thousands of numbers** and never use them (SEC-048). Every request with a new key gets one, and the server cannot tell one client from another. In a test, about 35,000 numbers taken in 16 seconds put 6 minutes between the next
  person and the door, for every train. A restart does not help, because the numbers are saved. This needs a limit for each client (Gate 6). Checking that the train exists before giving out a number would stop nobody who names a real one. A line for each train run would keep the harm to one train.
- **One client with many keys can still keep the sales busy** (SEC-049, SEC-018). Turns can be collected: in a test, 2,990 of them, gathered in half a minute, were used at one moment. 509 were served, and 2,481 heard `busy`. In a later test, 5,000 were used at one moment, and whoever heard `busy` asked again: all were served within 33 seconds, up to about 240 a second, although the door itself went at 10.
  Of the ordinary buyers beside them, half waited 3.3 seconds, and the last one 27. With three times as many ordinary buyers, and the server killed after 4 seconds, it was 16 and 34.5 seconds. Nobody lost a turn or a place. (Rough times, from a busy laptop.)
  While somebody does that, the door moves at a tenth of its speed, and everybody waits
  up to ten times as long. This too needs a limit for each client (Gate 6).
- **People who never come back** still use up their turn. Selling the berths takes little longer through that: at 100 people a second, all 576 berths were held after 6.4 seconds if everybody comes back, after 11.7 seconds if half of them
  are gone, and after 57 seconds if 90% are gone. These numbers come from a simulation in invented time, in which a sale costs nothing.
  **The wait in line is another matter,** because they hold up everybody behind them. In a model with a door of 200 and 90% of 100,000 people gone, half of the buyers for a quiet train waited for about 4 minutes, and with 10% gone for 1.5. Letting the door run faster when few turn up would help, but see below.
- **A clock that is set** more than an hour forward or back makes every ticket too old or too new, and costs everybody in line their place.
- **`ahead` is public** on purpose (SEC-047): a buyer wants to know how long it will take. It also tells anybody who sends one request how many people are waiting.

### Why the door skips empty numbers, and does not simply run faster

Three ways were compared in a model in invented time: 100,000 people in a minute, a door of 200 a second, 30% want the waitlist, 1% a quiet train. The train is full after about 2,300 sales. A sale costs nothing in this model.

| Way | Last answer after | Wait for the quiet train, half / 99% | Most people let in within one second | The same if somebody takes 20,000 numbers and uses them all at once |
|---|---|---|---|---|
| The door walks past every number | 278 s | 179 s / 217 s | 380 | 364 |
| It runs up to ten times as fast while few of those let in turn up | 94 s | 30 s / 33 s | 1,074 | 20,168 |
| A line for each train run, all sharing one speed | 288 s | 1 s / 1 s | 380 | 371 |
| **It skips numbers that are known to be empty** | 177 s | 78 s / 116 s | 380 | 2,421 |
| For comparison: a door that knows at once who will hear "sold out" | 163 s | 64 s / 102 s | 1,028 | 5,226 |

- **Running faster** is quick only because it lets in more people than the database can serve. People ask again up to a minute later, so the door learns too late that it was too fast. And it can be tricked: take many numbers, stay away until the
  door runs fast, then come all at once.
- **A line for each run** is best for the quiet train, but people who want the waitlist of the full train still stand behind empty numbers.
- **Skipping** comes close to the best possible. What remains of the wait are people who are really there: about 15,000 at 200 a second.

**A limit of one server.** Two servers at once, as after a crash with an overlapping start, or as planned for Gate 5, would each count for themselves and give out the same numbers, and take the higher numbers of the other one for none. That breaks the order
of the line, but none of the promises I1 to I6: the room only decides when somebody may ask. Gate 5 has to solve it.

**The price:** a client has to understand `queued` and ask again. And one person can still take many numbers with many keys, until there is sign-in.

## Akshay's reasoning

Not given yet.

## What would change my mind

The curve shows that the database handles the whole rush in time without a door, once "sold out" is answered from memory. Then shedding alone would be simpler.
Or the best rate changes so much from moment to moment that a fixed one leaves berths unsold. Then the door would have to follow the measured answer times.
