# 0023: The server remembers the timetable and "sold out" in its own memory, and never a free berth

- **Date:** 2026-12-29
- **Gate:** 4
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

In the rush, the database is asked the same two questions again and again: which run and which stops are these, and is anything free? Which answers may be
remembered, for how long, and where?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| No cache | Every question goes to the database | It spends most of its time on telling people that nothing is left | Database time per answer |
| The server's own memory | A few lines. Several servers would each remember for themselves, and each would ask once per second | Empty after a restart, so everybody asks at once | Share of answers that need no database |
| Redis | One more program to run, secure and keep up to date, one more package, and a trip over the network for every answer | If it is away, the server must still work. On one laptop it takes processor time and memory from the database | The same, and the time per trip |

## Decision

The server's own memory. A look there needs no trip at all, while Redis would be one more program to ask over the network for every answer. And with one server there
is nobody to share the answers with.

| What | How old it may be | Why that is safe |
|---|---|---|
| Run and stops for a train, date and two stations | 1 minute | They hardly ever change. Only journeys that exist are remembered, so made-up trains cannot fill the memory |
| "Sold out" for one journey in one class | 1 second | It can only be wrong in one direction: a berth that has just been freed is found up to a second later |

- **A free berth is never remembered** (I1). Every sale asks the database, and the rule there has the last word (0009).
- **Nobody is told "sold out" who has a berth.** A repeat after a lost answer must get its booking (I3). So before the answer from memory, the server
  asks the database for that one key. That is one look into an index, far cheaper than the search for a berth, but still one for nearly every user. If the profile shows that it
  matters, many keys can be looked up in one question.
  This look has two database connections of its own. In a rush of 1,700 people a second it is a load of its own, which must not take connections from sales, or from people who read or cancel.
  If it cannot be done in time, the answer is `busy`, never "sold out", because this person may have a berth.
- **Whoever wants to wait for a berth** goes on to the waitlist (0020), and gets no answer from memory.
- **When the second is over, one request asks for all.** Until its answer is there, the others still hear the old one. Otherwise they would all ask at that same moment,
  which is called a cache stampede. If the one that asks gets a berth, "sold out" is forgotten, and everybody asks again.

**While the database restarts,** both answers could still be given, but no berth can be held, with Redis or without it: only the database knows
what is free. People keep their places in the waiting room meanwhile (0022).

## Akshay's reasoning

Not given yet.

## What would change my mind

Gate 5 brings several servers. If they then have to share something that must not differ between them, such as the numbers of the waiting room, Redis and PostgreSQL
are compared again for that. Or a profile shows that filling many separate memories costs the database a noticeable part of its time.
