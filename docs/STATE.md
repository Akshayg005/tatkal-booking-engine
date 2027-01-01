# State

**Gates 2 and 3 are built.** Their sign-off by Akshay comes together with that of the later gates. Gates 0 and 1 are signed off.
**Gate 4, in progress.** The records 0016 to 0024 are provisional.
**Gate 5** is only planned: the records 0025 to 0028 are written and provisional, and [MAP.md](MAP.md#what-gate-5-adds) shows what it adds. Nothing of it is built.

## Done

- Working agreement, subagents and hooks.
- Decision records 0001 to 0007, and the spec.
- Tooling, the server with its health check, the one-command start, the CI workflow and the README.
- Reports from adversary, reviewer, docs-scout and security-auditor, and fixes for what they found.
- CI is green on GitHub, and the reviewer followed the README from a fresh clone without problems.
- Gate 1: tables and migrations, a database user with few rights, separate test databases, and booking, reading and cancelling.
- Gate 1 decisions 0008 to 0012, accepted by Akshay. The random tests moved to fast-check (0012).
- Gate 1 demos: 5,000 random sequences (56,173 bookings) without a double sale; the query plan with and without the index;
  the overlap rule removed in a throwaway copy.
- Gate 1 fixes for what adversary, reviewer and security-auditor found. The main one: buyers racing for one berth no longer get a 500.
- Gate 2 decisions 0013 to 0015, accepted by Akshay.
- Gate 2: a buyer who loses a race gets another free berth, a repeated request gives the same booking, and `npm run bench` compares five
  ways to handle the race. Results in [BENCHMARKS.md](BENCHMARKS.md): the speed of all five.
- Gate 2 safety run: each of the five ways went for a berth more than a million times, and no berth was sold twice. Without the rule in the
  database, two of the five sold berths twice.
- Gate 2 demos: two buyers of one berth with and without the rule, ten copies of one request, and a deadlock.

## Next

- Gate 3, built so far: holds with a price and a deadline, payments that confirm them or are marked for a refund, the worker that ends
  overdue holds, pays refunds back and tells passengers, the simulated outside world, and the waitlist. All of them start with the one command.
  `npm run chaos` kills servers, workers and PostgreSQL during all of this, and the data was right afterwards.
  The length of a line no longer matters for freeing a berth. Holds of many trains that are over at the same moment are ended together, and a class whose holds cannot be ended, or
  only slowly, does not hold up the other trains (SEC-035, SEC-040, SEC-041). It is not forgotten either while the other trains keep ending holds.
  The server and the worker refuse to run on tables that are older than their version, and the server and the simulated provider answer only under their own names.
  Finding a booking or a job by its id no longer reads all holds, everybody in line or all open jobs when PostgreSQL's statistics are from before the rush.
  The security audit and the adversary have finished with it. The demos are ready.
- Gate 4, built so far: database connections of their own for sales, joining a waitlist, other requests of buyers, payments and `/health` (SEC-003, SEC-042), `503` with `busy` instead of an error 500 when
  none is free, and a sale that is stuck no longer holds up other buyers.
  The load tool `npm run rush` plays the crowd, and its own tests check it against servers with known delays.
  Measured without a waiting room: the search for a free berth filled the database. It now makes one list of the taken berths,
  and so does the rule for joining the waitlist (0024).
  The second change was measured with 30 of 100 people asking for the waitlist. The database had about half as much to do at 100 and 200 people a second. At 400 a second, twice as many people got a place in line,
  and fewer were left without a final answer. No answer time that a buyer sees counts as a gain. Both changes are in [BENCHMARKS.md](BENCHMARKS.md#4-two-optimisations-predicted-and-measured), predicted against measured.
  The waiting room (0022) is built. Its first audit and attack led to changes: everybody keeps their place after `busy`, a crash or a forged number. The server now opens its database connections before it takes requests,
  and keeps them (0024). The load tool plays people who wait in the room. First runs with it showed that nearly
  everybody stood in line only to hear "sold out". Now they hear it at once from memory, before they take a number (0023), and the door skips the numbers of those who left (0022). An attack of this change found three gaps: in turns that were renewed with `busy`, and in a repeated request
  that heard "sold out" while its first copy got a berth. They are closed (0022, 0023). The first full rushes showed a second crowd half a minute after the first, because everybody in line was told the same pause. Now they come back at different times (0022). That has been audited and measured: the second crowd is gone.
  The door lets in 80 people a second, provisionally (0022). The numbers are in [BENCHMARKS.md](BENCHMARKS.md) and the README: 100,000 people without a broken promise, but the 0.5 seconds were kept in only two of three runs. The system is full between 400 and 500 people a second, and then it is the database.
  Still open for the exit of Gate 4: whether two of three runs are enough, or what else should change. What was measured about the five ways to handle a race is a note in 0013, and does not change its decision.
- Akshay accepts or changes the records 0016 to 0024, and the code follows. Then the sign-off of Gates 2 to 4.

## To settle in later gates

- **Several berths in one booking:** a transaction that takes more than one berth can run into a deadlock (0009), so it must always take
  them in the same order. PostgreSQL's report on who waited for whom is hidden by our log settings (`log_error_verbosity` in
  compose.yaml).
- **Clients that lose an answer:** they are safe only if they repeat with the same key. The README and our error answers say so, but
  whoever loses the key cannot find or cancel the booking (SEC-013). Sign-in (Gate 6) should list a user's own bookings.
- **Gate 4, races:** "rule and retry" and the lock on one berth race again in the big rush, through the whole server (0013).
- **Gate 4 or 5, a payment provider that is down for long:** the worker keeps trying in 4 lanes, and a try without any answer takes 5 seconds. So
  it gets through about 48 refunds a minute, and trying 1,000 of them once takes about 21 minutes. They hold up no messages. Once the provider answers
  again, each refund goes out when its next try is due, at most 5 minutes later. If that is too slow, pause the lanes together. One healthy refund behind 40 that
  hang waited 51 seconds (one run).
- **A clock that is set back:** the order of events comes from the database's clock (0018), so a later event of a booking can then carry the lower id. Keep that clock in step gradually, never by jumps.
- **Gate 5, one line for two servers:** each server counts for itself, so two of them give out the same numbers in the waiting room. That breaks the order, but no promise (0022). The plan for it is in 0025.
- **Waitlist after departure:** nothing checks when a train leaves, so whoever is still in line then stays `waiting`.
- **Gate 4, the lock of the waitlist:** freeing berths of the same class on the same train takes turns (0020). Measure it when many holds end together. If a buyer's unfinished sale is in the way, cancelling waits for it, and gives up after 2 seconds without having changed anything.
- **Gate 4, floods of one kind (SEC-042):** whoever keeps 50 requests waiting for one kind of work still shuts out others who want the same: 60 connections that read unknown ids, or that
  book a full train. That takes a limit for each client, which needs the real address first (SEC-015), and for holds also the waiting room (0022).
- **Many classes that are blocked at once:** the worker finds out about each blocked class by waiting 2 seconds for it. With 40 classes blocked for the first time, another class waited 84 seconds. Blocking them takes
  access to the database. A shorter wait for the worker could help, but in a rush of people who join a line it also has to wait for its turn, so measure it first.
- **Gate 4, limits per user (SEC-018):** one client can take every berth on a train, or fill its waitlist. Holds make this worse, because they cost nothing and can be
  renewed. It needs a limit on the active holds and places in line of each user, and on the length of a line, here or at sign-in (Gate 6), and before anything is deployed.
- **Gate 6, sign-in (SEC-017):** anyone who has a booking's id can read and cancel it, even after it was paid.
- **Before deploying:** set `ALLOWED_HOSTS` to the real names, because without it the server answers only on its own machine. The simulated provider confirms any booking for whoever can reach port 4000, so it must not go along. The database
  passwords and the secrets are public in compose.yaml (SEC-020). The setup step sends new passwords to PostgreSQL as they are.
  For a hosted database it should send a SCRAM hash instead (SEC-019, Gate 6). And nothing decides yet how long passengers' names
  are kept (SEC-018). A job that removes old runs must leave their rows in `lines` alone until nobody can book the run any more (0020).
- **Numbers in requests:** nothing converts text from an address into a number, so ids and dates are text (0010). Give every number
  in a body a maximum, because JSON rounds huge ones.
- **Gate 4, client addresses:** every client is logged with Docker's own address, so limits per address need `trustProxy` first (SEC-015).
- **Gate 4, logs:** a flood of short requests can still push out older log lines (SEC-009). Needs rate limits, and storage outside the container.
- **Gate 4, caching:** consider a Redis cache that answers queries while the database restarts. Holds and bookings (I1) must not
  be sold from a cache.
