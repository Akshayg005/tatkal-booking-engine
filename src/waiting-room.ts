import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { Busy, type Pools } from './db.ts';
import { isSigned, signMessage } from './payment-signature.ts';

const TURN = 60; // Seconds for which a turn stays open after it has come.
const OLDEST_TICKET = 3_600; // Seconds. Otherwise a door that keeps stopping would keep a turn open for ever.
const LONGEST_PAUSE = 30; // Seconds until somebody asks again, however long the line is. The train may be full by then.
const SAVE_EVERY = 1_000; // Milliseconds.

/** What is saved: how far the door is, the last number given out, and the highest one that may be given out before the next save. */
export interface Numbers { door: number; given: number; reserved: number }
export interface QueueOptions { perSecond: number; secret: string }
export type Answer = { turn: true } | { turn: false; ahead: number; askAgainInSeconds: number; ticket: string };

interface Surroundings extends QueueOptions {
  load: () => Promise<Numbers>;
  save: (numbers: Numbers) => Promise<unknown>;
  /** True while those who were let in cannot be served quickly. Then the door stops. */
  isBusy: () => boolean;
  tell?: (problem: unknown) => void; // Called when saving begins to fail, and without a problem when it works again.
  now?: () => number;
}

/** Lets people in by number, at a fixed speed, first come, first served (0022). It remembers no people, only a few numbers. */
export class WaitingRoom {
  readonly #around: Surroundings;
  readonly #now: () => number;
  #ready = false; // True once the saved numbers have been read.
  #away = false; // The last save failed.
  #door = 0; // Everybody up to this number may go on. Never beyond the last number.
  #last = 0; // The last number given out.
  #reserved = 0; // No higher number may be given out before the next save.
  #skip = { after: 0, to: 0 }; // Numbers that the server before this one reserved, and hardly gave to anybody.
  #credit = 1; // How many people the door may let in right now.
  #doors: number[] = []; // Where the door was at the end of each of the last seconds in which it was open.
  #opened = 0; // Milliseconds since the last of these.
  #ticked: number;
  #used = 0; // How many numbers were given out since the last save.
  #savedDoor = 0;
  #savedAt = -Infinity;
  #saving: Promise<void> | undefined;

  constructor(around: Surroundings) {
    this.#around = around;
    this.#now = around.now ?? Date.now;
    this.#ticked = this.#now();
  }

  /** Says whether it is the turn of whoever asks with this key. If not, they get a ticket, or keep the one they have. */
  async ask(key: string, ticket: string | undefined): Promise<Answer> {
    // In a sudden crowd, wait for the next numbers to be saved as taken. That takes a few milliseconds, and each save reserves more than the one before.
    for (let tries = 0; tries < 3 && this.#ready && !this.#away && this.#last >= this.#reserved; tries += 1) await this.#save();
    return this.#answer(key, ticket);
  }

  #answer(key: string, ticket: string | undefined): Answer {
    if (!this.#ready) throw new Busy();
    const mine = this.#read(key, ticket);
    // A number that this server has not reached comes from another one. Without this, the door would never get there.
    this.#last = Math.max(this.#last, mine ?? 0);
    if (mine !== undefined) return mine <= this.#door ? { turn: true } : this.#wait(mine, ticket as string);
    if (this.#last >= this.#reserved) throw new Busy();
    const straightIn = this.#door === this.#last && this.#credit >= 1 && this.#isOpen();
    this.#last += 1;
    this.#used += 1;
    if (!this.#away && this.#reserved - this.#last < this.#reserveFor(0) / 2) void this.#save();
    if (!straightIn) return this.#wait(this.#last, `${this.#last}.${signMessage('queue', this.#around.secret, `${this.#last}.${key}`, Math.floor(this.#now() / 1000))}`);
    this.#door = this.#last;
    this.#credit -= 1;
    return { turn: true };
  }

  /** Moves the door on, and saves the numbers once a second if they changed. Call it about ten times a second. Never fails. */
  async tick(): Promise<void> {
    const now = this.#now();
    const passed = Math.min(Math.max(now - this.#ticked, 0), 1_000); // Neither a program that was stuck nor a clock that is set lets a crowd in at once.
    this.#ticked = now;
    if (this.#isOpen()) {
      const { perSecond } = this.#around;
      if (this.#door >= this.#skip.after) this.#door = Math.max(this.#door, this.#skip.to);
      this.#credit += perSecond * passed / 1000;
      const steps = Math.min(Math.floor(this.#credit), this.#last - this.#door);
      this.#door += steps;
      this.#credit -= steps;
      if (this.#door === this.#last) this.#credit = Math.min(this.#credit, Math.max(1, perSecond / 10)); // A quiet time does not add up.
      this.#opened += passed;
      for (; this.#opened >= 1_000; this.#opened -= 1_000) this.#doors = [...this.#doors, this.#door].slice(-TURN - 1);
    }
    const changed = !this.#ready || this.#away || this.#door !== this.#savedDoor || this.#reserved - this.#last < this.#reserveFor(0);
    if (changed && Math.abs(now - this.#savedAt) >= SAVE_EVERY) await this.#save();
  }

  numbers(): Numbers {
    return { door: this.#door, given: this.#last, reserved: this.#reserved };
  }

  #isOpen(): boolean {
    return this.#ready && !this.#away && !this.#around.isBusy();
  }

  /** The number on a ticket, if the ticket is ours, for this key, and still good. */
  #read(key: string, ticket: string | undefined): number | undefined {
    const [, digits = '', signature = ''] = /^(\d{1,15})\.(.+)$/.exec(ticket ?? '') ?? [];
    if (digits === '' || !isSigned('queue', this.#around.secret, Buffer.from(`${digits}.${key}`), signature, { maxAge: OLDEST_TICKET, now: this.#now() })) return undefined;
    const number = Number(digits);
    const [doorOneTurnAgo = 0] = this.#doors.length > TURN ? this.#doors : [];
    return number <= doorOneTurnAgo ? undefined : number;
  }

  #wait(number: number, ticket: string): Answer {
    const people = number - this.#door;
    return { turn: false, ahead: people - 1, askAgainInSeconds: Math.min(Math.max(Math.ceil(people / this.#around.perSecond), 1), LONGEST_PAUSE), ticket };
  }

  /** How many numbers to save as taken in advance: at least a second's worth, or twice as many as the last moments used. */
  #reserveFor(perSecondNow: number): number {
    return Math.ceil(Math.max(this.#around.perSecond, 2 * perSecondNow));
  }

  #save(): Promise<void> {
    return this.#saving ??= this.#readAndSave().finally(() => { this.#saving = undefined; });
  }

  async #readAndSave(): Promise<void> {
    const now = this.#now();
    const seconds = Math.max((now - this.#savedAt) / 1000, 0.1);
    this.#savedAt = now;
    try {
      if (!this.#ready) {
        const saved = await this.#around.load();
        [this.#door, this.#last, this.#reserved] = [saved.door, saved.reserved, saved.reserved];
        this.#skip = { after: saved.given, to: saved.reserved };
        this.#savedDoor = saved.door;
        this.#ready = true;
      }
      const numbers = { door: this.#door, given: this.#last, reserved: Math.max(this.#reserved, this.#last + this.#reserveFor(this.#used / seconds)) };
      this.#used = 0;
      await this.#around.save(numbers);
      this.#reserved = numbers.reserved; // Only now, because after a crash everything above the saved number is given out again.
      this.#savedDoor = numbers.door;
      if (this.#away) this.#around.tell?.(undefined);
      this.#away = false;
    } catch (error) {
      if (!this.#away) this.#around.tell?.(error);
      this.#away = true;
    }
  }
}

/** Opens the room for one server, and gives the check that a route puts in front of its handler. */
export function openWaitingRoom(app: FastifyInstance, { queue, sales }: Pools, options: QueueOptions): preHandlerAsyncHookHandler {
  const room = new WaitingRoom({
    ...options,
    isBusy: () => sales.waitingCount >= sales.options.max,
    load: async () => {
      const { rows: [saved] } = await queue.query<Record<keyof Numbers, string>>('SELECT door, given, reserved FROM waiting_room');
      if (!saved) throw new Error('the table waiting_room must have one row');
      return { door: Number(saved.door), given: Number(saved.given), reserved: Number(saved.reserved) };
    },
    // With greatest(), a second server that is ahead of this one does not stop it for good. The two do not share a line, though (0022).
    save: ({ door, given, reserved }) => queue.query('UPDATE waiting_room SET door = greatest(door, $1), given = greatest(given, $2), reserved = greatest(reserved, $3)', [door, given, reserved]),
    tell: (problem) => {
      if (problem === undefined) app.log.info('the waiting room is open again');
      else app.log.error({ err: problem }, 'the waiting room cannot save its numbers, so its door has stopped');
    },
  });
  let timer: NodeJS.Timeout | undefined;
  app.addHook('onReady', async () => {
    timer = setInterval(() => void room.tick(), 100).unref();
    await Promise.race([room.tick(), sleep(1_000, undefined, { ref: false })]); // So that the first buyer need not come twice. Without a database, the server starts anyway.
  });
  app.addHook('onClose', (_app, done) => { clearInterval(timer); done(); });
  return async (request, reply) => {
    const { 'idempotency-key': key, 'queue-ticket': ticket } = request.headers;
    const answer = await room.ask(String(key).toLowerCase(), ticket as string | undefined);
    if (answer.turn) return;
    const { ahead, askAgainInSeconds } = answer;
    return reply.code(202).header('retry-after', String(askAgainInSeconds)).send({ status: 'queued', ahead, askAgainInSeconds, ticket: answer.ticket });
  };
}
