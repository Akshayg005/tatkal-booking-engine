# 0018: Events are saved with the change they report, in an outbox

- **Date:** 2026-12-29
- **Gate:** 3
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

A booking is confirmed, and the passenger must get a message. The booking is in our database, and the message goes to another program.
Our server can die at any moment between the two. How does no confirmation get lost?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Outbox: save the event in our database, in the same transaction as the booking, and let a worker send it | One table and a worker | A crash after sending and before noting it sends the message twice | Lost and repeated messages after random kills |
| Dual write: save the booking, then send the message | Nothing extra | A crash in between: a confirmed booking, and the passenger never hears of it | Same |
| Dual write, the other way round | Nothing extra | A crash in between: the passenger hears of a booking that does not exist | Same |
| Read the changes from PostgreSQL's own log | Another system to run | If it stops, the log fills the disk | Same; size of the log |

## Decision

The outbox. Four events are sent: a booking is confirmed, a paid booking is cancelled, somebody on the waitlist gets a berth (0020), and a payment must be refunded.

- **What it guarantees:** an event exists exactly when its change was saved, and it is sent at least once.
- **What it does not:** it can be sent twice, and a later event can arrive first. So a passenger could hear "confirmed" after the booking was
  cancelled. The ids are in the order of the events, so whoever receives them must ignore an id that they have seen, and must not let a lower id
  replace what a higher one said about the same booking.
- **A known limit:** the ids are made from the clock of the database. If that clock is set back between two events of one booking, the later event gets the lower id. Clocks that are
  kept right in small steps do not jump back. A number that is drawn while the booking is locked would close this, but every receiver would have to know it.
- **Who sent it:** every request is signed like the provider's messages to us (0017), over the time and the exact bytes, with a second secret. What the signature is for is part
  of it, so a request of ours never passes for a payment message, even if both secrets were equal. Whoever
  receives it must check that. A signature does not hide what is sent, so the worker accepts
  plain http only for this machine or for a name without a dot, as Compose gives them.
- **When it counts as done:** only if the answer repeats the id. A wrong address may answer 200 to anything, and the refund would be lost.

## Akshay's reasoning

Not given yet.

## What would change my mind

Several systems need the same events, or the outbox slows down the rush. Gate 5 looks at a message broker, which the worker would
then feed from this table.
