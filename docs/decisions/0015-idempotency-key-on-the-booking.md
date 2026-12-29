# 0015: Every booking request carries a key, which is stored on the booking

- **Date:** 2026-12-27
- **Gate:** 2
- **Status:** accepted

## Question

A buyer's phone sends a booking, and the answer gets lost. The phone sends the request again. How do we know that it is the
same request, so that it never books twice (I3)?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| The client sends a key, and we store it on the booking | One more unique index. Every client must send a key | Refusals are not remembered, so a repeat after "sold out" may get a berth that has become free | Time added per booking |
| The client sends a key, and we store every answer in a table of its own | A second table, an expiry time, and a state "still working on it" | A crash between two steps leaves a key without an answer. After the expiry, a late repeat books again | Same; size of the table |
| No key: refuse a second booking for the same name, train and day | Nothing for the client to do | Two people called Asha cannot travel on the same train | Not worth measuring |

## Decision

The first one. The request header `Idempotency-Key` holds a random UUID (version 4 or 7) that the client makes for each booking it wants, and sends again
with every repeat. The booking and its key are one row, saved at the same moment, so there is never one without the other.
A unique rule, `one_booking_per_key`, has the last word, as for I1.

| Situation | Answer |
|---|---|
| No key, or not a random UUID | 400 `bad_request`. It is required, because an optional key would make I3 optional too |
| The same request again | 201 with the same booking. If it has been cancelled since then, it says so |
| Two copies at the same moment | The second one waits for the first and then gets the same booking |
| The same key for a different journey, class or name | 422 `key_reused`, and nothing is booked |
| The first request was refused | Nothing was stored, so a repeat simply tries again. After `just_sold` or `sold_out`, repeat with the same key too: an earlier copy may still be on its way, and book if a berth becomes free |
| Our server gave a 500, or no answer came | The berth may be sold. Repeating with the same key gives the booking, or makes it |

- **Keys never expire.** They live as long as the booking does, so even a very late repeat is safe.
- **Headers in our route rules.** Every client sends headers that we do not know, so they cannot be refused like unknown fields in
  a body. Instead, a route declares the headers it uses, and its code sees only those in `request.headers`.

The header's name comes from an [IETF draft](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) that is not
a standard yet. It puts the key in quotes, which we do not. Like the draft, we answer 400 for a missing key and 422 for a reused one. For a
second copy that arrives while the first is still running, the draft suggests 409. Ours waits instead, and gives both the booking.

## Akshay's reasoning

> Never out of step

The booking and its key are saved together, so a crash cannot leave one without the other. The price is that refusals are not
remembered: a repeat after "sold out" looks again, and its answer can change.

## What would change my mind

Clients need the exact same refusal again as well, or the index on random keys turns out to slow down the rush in Gate 4.
