# 0019: The outbox is also the job queue, and one worker program empties it

- **Date:** 2026-12-29
- **Gate:** 3
- **Status:** provisional: picked by Claude so that work could start, waiting for Akshay to accept or change it

## Question

Messages and refunds must be tried until they work. What keeps these jobs, and what hands them out?

## Options

| Option | Cost | Failure mode | What we would measure |
|---|---|---|---|
| Our own table, the outbox (0018), and a worker of our own | About 60 lines that we must test | A mistake in handing out jobs is our own mistake. An idle worker still asks once a second | Time from saving to sending; jobs done twice |
| pg-boss, a queue inside PostgreSQL | A package to follow, with tables of its own | Its tables are changed by its updates, not by our migrations | Same |
| BullMQ, a queue in Redis | A package and a second database | A job cannot be saved together with the booking, so the outbox is needed anyway | Same |

## Decision

Our own table. The jobs are in the outbox already, so a queue would only be a second place for them.

- **Taking a job** moves its next try into the future, in one statement (`FOR UPDATE SKIP LOCKED`). Two workers never take the same
  one at the same moment, and no transaction stays open while we wait for the other program. We wait for it 5 seconds at most, and a job
  that was taken is not handed out again for 10. So the jobs of one round are sent at once, not one after another.
- **A job can still be done twice,** for example by a worker that was slow or died before it noted the job as done. Whoever receives it
  must recognise a repeat by its id (0018).
- **If the worker dies,** the job's next try comes, and somebody takes it again. If the try fails, the same happens.
- **The wait doubles** from 10 seconds up to 5 minutes. A job is never given up. After ten tries, every further one is logged as an
  error.
- **Done jobs** are marked, not deleted. Clearing them out is left for Gate 6.

The worker is a second program, `src/worker.ts`, from the same image as the server. It also ends holds (0016). It can be stopped and
started on its own, and several may run at once.

## Akshay's reasoning

Not given yet.

## What would change my mind

Jobs that need priorities, schedules or many thousands a second.
