# 0010: Booking ids are UUIDs made by the database

- **Date:** 2026-12-23
- **Gate:** 1
- **Status:** accepted

## Question

What identifies a booking, inside the database and in the address `/bookings/<id>`?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Counting numbers: 1, 2, 3 | The smallest and fastest | Anyone can guess the next booking, and count how many we sell. Large numbers arrive in JavaScript as text | Index size |
| UUID version 4, fully random | 16 bytes instead of 8 | New rows land all over the index, which slows down writing once the index outgrows memory | Index size; writes per second |
| UUID version 7, time first and then random | 16 bytes instead of 8 | The id shows when the booking was made | Same |

## Decision

UUID version 7 for bookings, made by PostgreSQL's own `uuidv7()`. New ids land next to each other in the index, and they
cannot be guessed in practice. An id is text everywhere in our code and in addresses, so nothing has to be converted.

Runs and berths use small counting numbers inside the database. These never leave the server: the outside world says
train, date, coach and berth number.

An id that is hard to guess is not a permission. Until Gate 6 adds sign-in, anyone who has a booking's id can read and
cancel it, so answers leave out the passenger's name.

## Akshay's reasoning

> Safe and quick

Nobody can guess an id in practice, and new ids are still quick to write during the rush, because they land next to each
other in the index.

## What would change my mind

The time inside the id turns out to reveal something that matters, or its size is a measurable part of the cost in Gate 4.
