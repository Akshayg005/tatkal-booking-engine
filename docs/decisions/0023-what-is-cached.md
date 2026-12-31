# 0023: The server remembers "sold out" in its own memory, and never a free berth

- **Date:** 2026-12-29, changed on 2026-12-30 after the first rush with the waiting room, and on 2026-12-31 (one pass for each run, and one booking at a time for each key)
- **Gate:** 4
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

In the rush, nearly everybody asks the same question, and nearly everybody gets the same answer: nothing is free. Which answers may be remembered, for how long, and where?

In a first rush of 100,000 people through the waiting room, the train was full after 17 seconds. Still, 95% of all requests came from people who stood in line only to hear "sold out", and answering them kept the server's thread
85% busy. (One run, in which the load tool was too slow, so these are no exact numbers.)

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| No cache | Every question goes through the door and to the database | Most people wait in line for minutes to hear that nothing is left | Time until everybody has an answer |
| The server's own memory | A few lines. Several servers would each remember for themselves, and each would ask once per second | Empty after a restart, so people stand in line again until the first search | Share of answers that need no search |
| Redis | One more program to run, secure and keep up to date, one more package, and a trip over the network for every answer | If it is away, the server must still work. On one laptop it takes processor time and memory from the database | The same, and the time per trip |

## Decision

The server's own memory. A look there needs no trip at all, while Redis would be one more program to ask over the network for every answer. And with one server there
is nobody to share the answers with.

**Only "sold out" is remembered,** for one journey in one class. It can only be wrong in one direction: a berth that has just been freed is found a moment later.

- **The answer comes before the door** of the waiting room (0022), without a number. Nobody gets a berth past the line this way, only a refusal. Behind the door, it would not make the line shorter.
- **A free berth is never remembered** (I1). Every sale asks the database, and the rule there has the last word (0009).
- **Nobody is told "sold out" who has a booking.** A repeat after a lost answer must get its booking (I3). So before the answer from memory, the server
  looks for the key in the database. That is one look into an index, far cheaper than the search for a berth. Whoever has a booking with this key goes the usual way, through the door.
  If the look cannot be done in time, the answer is `busy`, never "sold out".
- **One question for many keys.** Whoever comes while the server is asking the database shares the next question with everybody else who has come meanwhile. With a question for each key, three connections managed about 3,700 looks a second on a laptop with
  nothing else to do. If 500 people came at the same moment while the laptop was also busy with other tests, some of them heard `busy` for no good reason. The price: if a question fails, everybody who shares it hears `busy`, and can ask again. Nobody waits longer than
  half a second for a question to begin.
- **Nor whose booking is just being made.** If a connection breaks, a phone sends its request again at once, while the server may still be working on the first copy. So the server knows the key of every request that it is working on, from the
  moment it arrives until its answer is ready, also while it is held up at the door. If another copy is there, or comes while the server looks for the key in the database, the request goes the usual way too.
- **One key books one thing at a time.** The usual way has a gap of its own: one copy waits for a connection, the other one searches and hears "sold out", somebody cancels, and the first one gets the berth. An attack on the real server found 13 such cases in 18,257 "sold out".
  And one client that repeated its own booking over 24 connections took up all connections for sales, which kept the door shut for everybody (SEC-049). One rule ends both:
  - **Copies share one try.** Whoever is through the door while a copy of theirs is being booked waits for that, and gets the same answer. That is what 0015 promises for two copies at the same moment. Here the second copy waits in the server, without a connection.
    The rules in the database stay as they are. They still count when copies reach different servers.
  - **The same key for something else** waits too. If the key has got its booking, the answer is `key_reused`. If not, it is `busy`, and a repeat looks again. The same goes for a copy that wants to wait for a berth when the first one did not.
  - **"Sold out" needs everybody.** If the shared try finds nothing while another copy is still on its way through the server, for example at the door, that copy may yet get a berth. Then the answer is `just_sold`, which says to send the same request again.
  - **A copy that hangs keeps its buyer out for as long as its own time limits allow:** 1.5 seconds when the database goes quiet in the middle of a sale, and under 5 seconds whatever happens (SEC-013). All copies then hear the same error, and the next one starts anew.
- **Two cases are left,** and both are very rare: the first copy is held up on the network, and arrives after the second one has heard "sold out". Or the server gave up on the first copy because the database was too slow, and the database saves its booking
  a moment later. Then a berth is held that its buyer does not know of, until the hold ends or they ask again with the same key.
- **Whoever wants to wait for a berth** goes on to the door and the waitlist (0020), and gets no answer from memory.

### How the memory stays fresh

- **It begins with a search that found nothing,** made by somebody whose turn it was. From then on, the server watches this journey: once a second it searches by itself, one search for each run, and books nothing.
  If this were left to the buyers, the memory would lapse whenever there is a line, because the next buyer for this journey may stand behind thousands.
- **The answer can change in both directions.** If the search finds a free berth, people go through the door again. The server keeps watching, and may find a second later that the berth is gone.
- **An answer is good for 2 seconds,** counted from the START of its search, because a berth may become free while the search runs. If a search hangs or fails, the old answer lapses, and people go through the door.
- **It stops** when nobody has asked about the journey for 70 seconds. The longest pause that the waiting room tells people to make is 60 seconds (0022), and nobody comes back at that very moment. So whoever does as told finds the journey still watched.
- **At most 200 journeys** are watched. A train with ten stops has 45 in each class. Beyond that, the one that nobody has asked about for the longest time is forgotten, and its buyers go through the door. So nobody can push out a popular
  journey by asking for many others. A train with 60 stops has 1,770, so there only the 200 that were asked about last are watched. Only searches for trains and stations that exist can find nothing, so made-up ones never get in.
- **One pass over the bookings of a run answers all its journeys.** The database first merges, for each berth, all parts that are taken, and then compares each journey with that. A sale looks at the bookings once for its one journey. Doing the same here for
  every journey took more than the limit of a second on a long train on which every part is sold by itself (SEC-050). Both use the same conditions for which bookings keep a berth, and a test compares their answers.

  | Full class of 576 berths | Journeys | A search for each journey | One pass |
  |---|---|---|---|
  | 10 stops, whole journeys sold | 200 | 79 ms | 3 ms |
  | 10 stops, every part sold by itself | 200 | 334 ms | 5 ms |
  | 60 stops, every part sold by itself (33,984 bookings) | 45 | 460 ms | 18 ms |
  | the same | 200 | over the limit of 1 s | 18 ms |
  | 60 stops, half of all parts sold, at random | 200 | not timed | 39 ms |

  (Median of 5 on a laptop, in a database that did nothing else, 2026-12-31. For all 1,770 journeys of 60 stops, both gave the same answers.)
  While others book and cancel on the train with 60 stops, one pass takes longer: half of them 40 to 81 ms, the longest 287 ms. These times are rough, from a laptop that was doing other work as well. They are still far below the limit of a second.
- **What it may cost at worst.** The runs are searched one after the other, beginning with the one that was asked about last, on one connection. That costs one trip to the database for each: 200 journeys on 200 different full trains took 0.47 seconds of every second. After half a second, no further search begins in this round. A single one is ended by the database after
  a second. That run then rests for 10 seconds, and comes last when it is tried again. So a slow train costs its own answers: its buyers go through the door. The others can miss a round when it is slow for the first time, and then their buyers go
  through the door for about a second. Each later try of the slow train can cost them another short gap: in a test of 45 seconds with three other runs, a first gap of 1.1 seconds and then two of 31 and 46 ms, and they had their answers from memory 97% of the time (a busy laptop again). If a search fails for any other reason, the round ends, and the next one begins a second later.
- **Database connections of its own** for the looks and the searches: three. In a rush of 1,700 people a second, the looks are a load of their own, which must not take connections from sales, or from people who read or cancel.

### What is not remembered

The timetable, which means the run and the stops for a train, a date and two stations. An earlier version of this record wanted to keep it for a minute. In a run with 100 people a second, that question took 1.3% of the time that all
statements took in the database, so it is not worth a second memory.

**While the database restarts,** no berth can be held, with Redis or without it: only the database knows what is free. People keep their places in the waiting room meanwhile (0022).

## Akshay's reasoning

Not given yet.

## What would change my mind

Gate 5 brings several servers. If they then have to share something that must not differ between them, such as the numbers of the waiting room, Redis and PostgreSQL
are compared again for that. Or a profile shows that filling many separate memories costs the database a noticeable part of its time.
