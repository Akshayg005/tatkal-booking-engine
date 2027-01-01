# 0026: HAProxy spreads the requests over three servers

- **Date:** 2027-01-01
- **Gate:** 5
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it. Nothing of this is built yet

## Question

Three servers need one address. What stands in front of them, how does it notice that one of them is gone, and which server gets which request?

## Options: the program

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| HAProxy 3.4 LTS | A configuration language of its own | It is a single point of failure, like every option here | Failed requests and seconds until a killed server gets no more of them; time added to an answer |
| nginx, the free version | The best known one | No active checks: it learns that a server is gone from requests that fail. No queue in front of a full server | The same |
| Caddy | The shortest configuration, and https without further work | No documented queue, and counts for each server only of what runs right now | The same |

## Options: which server gets a request

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| In turn, or the one with the fewest open requests | Nothing | Two copies of one request can be on two servers at once, and neither knows of the other (see below) | How evenly the work is spread |
| By the key of the booking: the same `Idempotency-Key` always goes to the same server | The balancer has to read a header. Requests without a key are spread in turn | Keys move whenever the set of servers changes: one dies, drains or comes back. Then a copy can meet a server that does not know of the first one | The same, and wrong "sold out" answers during a kill and during a rolling restart |

## Decision

HAProxy 3.4 LTS: it checks the servers actively, can hold requests back in front of a full server, and counts for each server, all in the free version. Bookings go by their key, everything else in turn.
The settings below come from the [manual of 3.4](https://docs.haproxy.org/3.4/configuration.html). What only a test can show is listed at the end.

- **Why by the key:** the server knows which keys it is working on. Copies of a request that are there at the same moment share one try, so none of them hears "sold out" while another one gets the berth (0023). That knowledge is in the memory of ONE server, so both copies should go to the same one.
  - `balance hash req.hdr(idempotency-key),lower`, because our keys count the same in upper and lower case.
  - `hash-type consistent`. With the default, most keys change their server whenever one comes or goes. With this one, only those of the server that changed do.
  - Every server has a fixed id and the same weight, between 10 and 100. Whether the keys are then spread evenly has to be measured.
- **What moving keys mean for I3.** A key goes to another server when its own one dies, and also when it drains, when it comes back, when the balancer sends the request again, and when the server's queue is full. So every rolling restart moves the keys of each server twice.
  - **What stays certain:** one key never gets two bookings, whichever servers its copies reach. The rule in the database does that (0015), and our tests try it with eight servers.
  - **What can go wrong:** the first copy is still at work on the old server, and the phone, which has lost its connection, sends a second one. That goes to the new server, which knows nothing of the first. It finds no berth, by its own search or from its memory, and says "sold out". Then somebody cancels, and the first copy gets
    the berth. The buyer does not know of it until the hold ends, or until they ask again with the same key.
  - **For how long:** a server works on a request for less than 5 seconds (SEC-013). So the gap is open for that long after each move, and only for people whose first copy got no answer.
  - **Choices:** (a) accept it. (b) Write every key into the database before work on it begins, so that all servers know it: one more write for every request, also for those who only hear "sold out". (c) Say `just_sold` instead of "sold out" for 5 seconds after each move: the whole crowd would ask again,
    just when a server is missing. (d) Leave it to the only one who knows that there were two copies: the client.
  - **Chosen for now: (d).** Whoever has sent a copy that got no answer, and then hears "sold out", asks once more after 5 seconds, with the same key. By then the first copy has ended, and the repeat finds its booking if there is one. It costs one request, only for those concerned, and it also covers the case in 0023 in which
    the database saves a booking just after the server gave up on it, unless that takes longer than 5 seconds. 0015 already tells clients to repeat with the same key after "sold out". It does not say when, so the README has to. A client that does not do it is in the same place as with (a).
- **Its own question about health.** `/health` says 503 when the DATABASE is away. A balancer that follows it would take out all three servers at once, and with them the answers that need no database. So it asks another
  question: "do you still take new requests?" Only a server that is shutting down says no. `/health` stays for people and for Compose.
  - **Corrected on 2027-01-02:** "no" is a 200 with a header of its own (`x-shutting-down`), and the balancer is told to look for it (`http-check expect error-status L7OKC`, to be checked against the version that we pin). The server then gets nothing new after a single check, and finishes what it has. The first plan was a 404 with `http-check disable-on-404`.
    But HAProxy cannot tell that from a path that a server does not know, for example an older version during an update, and if all servers say it, nobody is served. A 503 would need three failed checks. The balancer asks every 2 seconds, unless told otherwise.
  - The check has to be written out in full (`http-check send` with method, path, HTTP/1.1 and a Host), or our `ALLOWED_HOSTS` refuses it.
- **Shutting down:** first say no to the balancer, then wait until it has noticed (more than one check, so more than 2 seconds), then stop. That takes longer than today's limits allow (8 seconds in the server, 10 in Compose), so both have to grow.
- **Three services with names of their own** in `compose.yaml`, and not three copies of one: Compose replaces all copies at the same time, so there would be no rolling restart. Only the balancer has a port to the outside.
- **Database connections:** each server keeps 22 open (0024), so three have 66, and a worker may open up to 10 more. PostgreSQL allows 100, and our tests alone may need 93. So one laptop cannot run three servers and the tests beside each other.
  Provisional: `max_connections` goes to 200 with Gate 5. What that costs in memory is not known yet, so the database's memory and the speed of one server are measured before and after the change. The numbers of Gate 4 stay at 100.
- **Who is asking:** the balancer overwrites `X-Forwarded-For` (`http-request set-header`) instead of adding to it, and deletes `X-Forwarded-Host` and `X-Forwarded-Proto`. The server believes only the balancer's address. Otherwise anybody could choose their own address (SEC-015).
  - On this laptop that will probably not be enough to tell clients apart: a request from outside comes to our containers from the address of Docker's gateway, whoever sends it, and the balancer will be one of these containers. To be tested with two clients that have addresses of their own.
  Fastify's `trustProxy` wants an address or a network: a host name stops the start, and a number would trust nobody. So the balancer needs a fixed address or a network of its own.
- **`ALLOWED_HOSTS`** has to know the name that the balancer's check uses, and the payment provider has to send its messages to the balancer (`SERVER_URL`).
- **Sending a request again:** only if the server never took the connection, and once (`retries 1`, `option redispatch`; repeating only after a failed connection is the default). So requests that a killed server had already taken fail, and the client repeats them. Every POST of ours is safe to repeat, but only a client knows how
  long it still wants to wait (0028).
- **Nothing may stay without a limit.** By default, HAProxy has none for the connections of a server, for the queue in front of it, and for the time that a server may take to answer. All of them have to be set.
- **What we can read from it, for each server:** sessions, answers by kind (2xx to 5xx), failed connections, and requests sent again or to another server. The total number of requests is not counted for each server.
- **Caddy's https** needs a public domain, the ports 80 and 443, and storage that lasts. So it is no argument before Gate 6.

### What to expect from three servers

A prediction, written before anything was built, so that the measurement can prove it wrong:

- **Berths are not sold faster, and the last answer does not come earlier.** All servers share one door (0025), and its speed follows from the line for the waitlist, which one database keeps in one order. In the rushes of Gate 4 the door let in 80 to 100 people a second, and one line takes about 130.
- **The first minute gets better.** There the server's one core is what is full (0025): once, "queued" took up to 2.2 seconds, and it needs no database. Three servers have a core each.
- **On one laptop, less than three times as much even there.** The servers, the balancer, PostgreSQL and the load tool share its 8 logical cores. In the busiest seconds the laptop was already half busy or more, and its processor got slower. So we say for each number which of the two was full, the server or the laptop.
- **What three servers really buy:** one of them may die, or be replaced, while people go on buying.

### What only a test can show

How evenly the keys are spread over three servers. How long it takes until a killed container gets nothing more. What a client hears when a server dies in the middle of its request. Whether draining by command behaves like the header. And that 3.4.11 behaves like 3.4.0, whose source was read.

## Akshay's reasoning

Not given yet.

## What would change my mind

The keys are spread so unevenly that one server is full while another is idle. Or the host of Gate 6 brings a balancer of its own that can do the same.
