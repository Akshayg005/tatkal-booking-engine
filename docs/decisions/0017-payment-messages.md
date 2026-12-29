# 0017: Payment messages are signed, and each payment is stored once

- **Date:** 2026-12-29
- **Gate:** 3
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

The payment provider is simulated. It is a small program in this repository, and no real money moves.

## Question

The provider calls our server to say "payment 81 has succeeded". Anybody could send such a message, and the provider sends it again
if our answer gets lost. How do we know that it is real, and how does one payment confirm at most one booking (I3)?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Store each payment once, under the provider's payment id, in the same transaction as the booking | One table | A provider that uses an id twice would lose a payment | Repeated messages; payments neither used nor refunded |
| Remember the id of each message | One table | The provider reports one payment in two different messages, and both count | Same |
| Only look at the booking: if it is confirmed, ignore the message | Nothing | A buyer pays twice for one booking, and nobody notices the second payment | Same |

## Decision

The first one.

- **Real or not:** the provider signs the time and the exact bytes of the message with a secret that both know (HMAC-SHA256). A
  wrong signature, or one older than five minutes, gets 401, before the message is even read as JSON.
- **One transaction** stores the payment and confirms the hold. A second copy finds the payment there, changes nothing, and gets
  200. Any other answer than 200 makes the provider send the message again later.
- **A payment belongs to one booking at most.** The booking stores the payment's id, and the database accepts only a
  payment that was made for this very booking.
- **"Payment failed" changes nothing.** The hold runs on, and the buyer may try again. So it does not matter in which order messages
  arrive.

| The payment | What happens |
|---|---|
| In time, and the right amount | The hold becomes a booking |
| After the deadline (I6), or for a cancelled booking | Refund |
| A second payment for the same booking, a wrong amount, or an unknown booking | Refund |
| The booking id is not an id at all, such as `urn:uuid:...` or `42` | Refund, and an error in our log |
| The payment number was used before, for another booking or amount | Nothing is saved. An error in our log shows both, so that a person can act on it |
| The payment number, the amount or the whole message is unreadable | 400, and an error in our log with the payment number, if that can be read. Only a person can refund it |

All of this is only for messages with a correct signature. The log shows just the first part of a booking id, because the whole id is enough to
cancel the booking.

**Refunds are kept until they are done.** The refund is written down in the same transaction as the payment, as a job (0019). It is
tried again until the provider says yes, however long that takes. It carries the payment's id, so asking twice pays back once.

Cancelling a paid booking refunds all of it. Rules about fees are left out of this project. The price is stored on the booking when
the hold is made, from an invented fare for each train and class.

## Akshay's reasoning

Not given yet.

## What would change my mind

A provider whose payment ids can repeat, or one that confirms a refund only later, in a message of its own.
