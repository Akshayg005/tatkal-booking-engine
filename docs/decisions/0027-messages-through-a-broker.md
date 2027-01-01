# 0027: Messages to passengers go through NATS, refunds do not

- **Date:** 2027-01-01
- **Gate:** 5
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it. Nothing of this is built yet

## Question

The worker sends each event from the outbox straight to its receiver (0018). With several receivers, or one that is away for long, the outbox grows in the database that sells the berths. Does a message broker belong in between, which one, and what must stay in order?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| None: the outbox stays the only queue | Nothing. Each new receiver needs marks of its own in the table | A receiver is away for an hour: the table grows, and every try costs the selling database a little | Size of the outbox and its share of the database's time while the receiver is away |
| NATS with JetStream | One more small program (2.15) and its package, made of ES modules like ours. It saves to the disk before it confirms only if it is told to (`sync_interval: always`), which is the slowest way to write. The documentation gives no number, so it has to be measured | Without that setting, a power cut can lose messages that it has confirmed | Messages lost and repeated after random kills; messages per second; its memory |
| RabbitMQ | A heavier program: its documentation advises 4 GB of memory for real use, and this laptop often has less than that free. [It confirms only what is saved](https://www.rabbitmq.com/docs/confirms), if the queue is made for it | Under load it takes memory away from the database | The same |
| Kafka or Redpanda | Far more program than four kinds of events need | It takes a gigabyte or more before the first message | Not measured |

An honest note: with one worker and one receiver, **the first option is enough.** A broker pays off with the second receiver. [PLAN.md](../../PLAN.md) asks for one in this gate, so that a message that arrives twice can be seen and handled. That is a reason to learn from it, and not a need of the system.

## Decision

NATS with JetStream and `sync_interval: always`, for the messages to passengers. Refunds stay as they are.

- **The outbox stays.** It is the only place where an event is saved together with its change. The worker passes the event on to the broker, and marks it as done only after the broker has confirmed it. A crash in between sends it twice.
- **Refunds never go through the broker alone.** They are done only when the payment provider has answered with their id (0017, I6). A confirmed message says only that somebody has it, not that the money went back.
- **What must stay in order: the events of ONE booking,** such as "confirmed" before "cancelled". Nothing else. The broker does not promise even that after a repeat, so the order lies in the ids, as today: the receiver keeps the highest id for each booking, and an older one does not
  replace it. NATS would keep the order also after a repeat, but only if it hands out one message at a time (`MaxAckPending: 1`). Then one slow message holds up those of everybody.
- **The signature must last as long as a message may wait.** Today's signatures are refused after five minutes (0017), so a message that waits longer in the broker would be refused each time it comes. These messages need a purpose and an age of their own, and repeats are caught by their saved ids.
- **A message that nobody has confirmed within 30 seconds is sent again** (the default). So the receiver has to be done with it earlier, or say that it is still at work.
- **The receiver ignores what it knows.** The broker drops repeats by their id only for about two minutes, and a worker can be away for longer. So the receiver saves the ids that it has handled, together with what it did.
- **If the broker is away,** the outbox waits, and nothing is lost. The sale of berths does not notice.
- **The order of building:** the line, the balancer and the kill test come first (0025, 0026). The broker comes last, because nothing else needs it.
- **New packages:** the program and its package for Node are pinned in [VERSIONS.md](../VERSIONS.md) when they are first used, and not before this record is accepted or kept as it is.
- **Not confirmed by the documentation:** whether NATS keeps a confirmed message after a mere kill of the program without `sync_interval: always`. So our kill test runs with the setting, and once without it.

## Akshay's reasoning

Not given yet.

## What would change my mind

It stays at one receiver: then the broker is only one more thing that can break, and the outbox alone is the better answer. Or our kill test finds a message that was confirmed and then lost, in spite of the setting.
