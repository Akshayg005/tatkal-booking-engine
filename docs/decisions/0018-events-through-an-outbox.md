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

The outbox. Three events are sent: a booking is confirmed, somebody on the waitlist gets a berth (0020), and a payment must be refunded.

- **What it guarantees:** an event exists exactly when its change was saved, and it is sent at least once.
- **What it does not:** it can be sent twice, and a later event can arrive first. So every event has an id, and whoever receives it must
  ignore an id that they have seen. The simulated message service and the simulated provider both do.

## Akshay's reasoning

Not given yet.

## What would change my mind

Several systems need the same events, or the outbox slows down the rush. Gate 5 looks at a message broker, which the worker would
then feed from this table.
