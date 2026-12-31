import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Busy, type Pools } from './db.ts';
import { isSigned, signMessage } from './payment-signature.ts';

declare module 'fastify' {
  interface FastifyReply { ticketIfBusy: (() => string) | undefined }
}

const TURN = 90; // Seconds for which a turn stays open after it has come. Longer than the longest pause, or somebody who does as told could miss it.
const OLDEST_TICKET = 3_600; // Seconds. Otherwise a door that keeps stopping would keep a turn open for ever.
const LONGEST_PAUSE = { atFirst: 45, atMost: 60 }; // Seconds until somebody asks again. The train may be full by then. It grows with the line. The memory for "sold out" counts on the second one (0023).
const ASK_PER_SECOND = 1_000; // How often all people in line may ask together, before the longest pause grows.
const SAVE_EVERY = 1_000; // Milliseconds.
const SPEED_WHILE_BUSY = 0.1; // Of the usual speed. Not 0, or whoever keeps the sales busy could shut out everybody else (SEC-049).
export const TICKET = 'queue-ticket'; // The header, in requests and in answers.

/** What is saved: how far the door is, the last number given out, the highest one that may be given out before the next save, and for how many seconds the door has been open so far. */
export interface Numbers { door: number; given: number; reserved: number; openSeconds: number }
export interface QueueOptions { perSecond: number; secret: string }
export type Answer = { turn: true; ticket: string } | { turn: false; ahead: number; askAgainInSeconds: number; ticket: string };

/** What a good ticket stands for. */
type Ticket = { inTurn: true } | { inTurn: false; number: number };

interface Surroundings extends QueueOptions {
  load: () => Promise<Numbers>;
  save: (numbers: Numbers) => Promise<unknown>;
  /** True while those who were let in cannot be served quickly. Then time in here runs slower: the door, and the turns too. */
  isBusy: () => boolean;
  tell?: (problem: unknown) => void; // Called when saving begins to fail, and without a problem when it works again.
  now?: () => number;
  random?: () => number; // From 0 to 1, like Math.random.
}

const BLOCK = 1_024;

/** Numbers in line whose people have left. One bit for each, in blocks, so 100,000 numbers take about as much memory as a small picture. */
class EmptyNumbers {
  readonly #blocks = new Map<number, { bits: Uint32Array; count: number }>();

  has(number: number): boolean {
    return ((this.#blocks.get(Math.floor(number / BLOCK))?.bits[(number % BLOCK) >> 5] ?? 0) & (1 << (number % 32))) !== 0;
  }

  add(number: number): void {
    const index = Math.floor(number / BLOCK);
    let block = this.#blocks.get(index);
    if (!block) this.#blocks.set(index, block = { bits: new Uint32Array(BLOCK / 32), count: 0 });
    const word = (number % BLOCK) >> 5;
    block.bits[word] = (block.bits[word] ?? 0) | (1 << (number % 32));
    block.count += 1;
  }

  /** How many there are from the first number (not included) to the last one (included). */
  between(first: number, last: number): number {
    let sum = 0;
    for (const [index, { count }] of this.#blocks) {
      const [begin, end] = [index * BLOCK, (index + 1) * BLOCK - 1];
      if (begin > first && end <= last) sum += count;
      else for (let number = Math.max(begin, first + 1); number <= Math.min(end, last); number += 1) if (this.has(number)) sum += 1;
    }
    return sum;
  }

  /** Forgets what lies up to this number, as far as whole blocks do. */
  forget(number: number): void {
    for (const index of this.#blocks.keys()) if ((index + 1) * BLOCK - 1 <= number) this.#blocks.delete(index);
  }
}

/** Lets people in by number, at a fixed speed, first come, first served (0022). It remembers no people, only a few numbers, and which of those in line have become empty. */
export class WaitingRoom {
  readonly #around: Surroundings;
  readonly #now: () => number;
  readonly #random: () => number;
  #ready = false; // True once the saved numbers have been read.
  #away = false; // The last save failed.
  #door = 0; // Everybody up to this number may go on. Never beyond the last number.
  #last = 0; // The last number given out.
  #reserved = 0; // No higher number may be given out before the next save.
  #skip = { after: 0, to: 0 }; // Numbers that the server before this one reserved, and hardly gave to anybody: from the first (not included) to the second.
  readonly #empty = new EmptyNumbers();
  #inLine = 0; // How many people were waiting a moment ago.
  #credit = 1; // How many people the door may let in right now.
  #doors: number[] = []; // Where the door was at the end of each of the last seconds in which it was open. While the sales are busy, these take ten times as long.
  #opened = 0; // Milliseconds since the last of these.
  #openSeconds = 0; // How many of these seconds there have been, also before the last start.
  #ticked: number;
  #used = 0; // How many numbers were given out since the last save.
  #savedDoor = 0;
  #savedOpenSeconds = 0;
  #renewedAt = -1; // The open second in which a turn was last renewed.
  #savedAt = -Infinity;
  #saving: Promise<void> | undefined;

  constructor(around: Surroundings) {
    this.#around = around;
    this.#now = around.now ?? Date.now;
    this.#random = around.random ?? Math.random;
    this.#ticked = this.#now();
  }

  /** Says whether it is the turn of whoever asks with this key. They get a ticket, or keep the one they have. */
  async ask(key: string, ticket: string | undefined): Promise<Answer> {
    // In a sudden crowd, wait for the next numbers to be saved as taken. That takes a few milliseconds, and each save reserves more than the one before.
    for (let tries = 0; tries < 3 && this.#ready && !this.#away && this.#last >= this.#reserved; tries += 1) await this.#save();
    return this.#answer(key, ticket);
  }

  #answer(key: string, ticket: string | undefined): Answer {
    const mine = this.#read(key, ticket);
    if (mine && ticket !== undefined) return mine.inTurn ? { turn: true, ticket } : this.#wait(mine.number, ticket);
    if (this.#last >= this.#reserved) throw new Busy(); // Also until the saved numbers are read, because both are 0 then, and no ticket counts.
    const straightIn = this.#door === this.#last && this.#credit >= 1 && !this.#away && !this.#around.isBusy();
    this.#last += 1;
    this.#used += 1;
    if (!this.#away && this.#reserved - this.#last < this.#reserveFor(0) / 2) void this.#save();
    const fresh = this.#sign('queue', this.#last, key, Math.floor(this.#now() / 1000));
    if (!straightIn) return this.#wait(this.#last, fresh);
    this.#door = this.#last;
    this.#credit -= 1;
    return { turn: true, ticket: fresh };
  }

  /**
   * The ticket for somebody who hears "busy" and was let in with this one: its time starts anew, but the hour does not. A ticket whose turn has not come stays as it is.
   * It stands for no number in line any more, only for a turn at this open second. So whatever happens in line, or a crash, cannot end it early.
   */
  renew(key: string, ticket: string): string {
    const mine = this.#check(key, ticket);
    if (!mine || (!mine.renewed && (mine.count > this.#door || this.#empty.has(mine.count)))) return ticket;
    this.#renewedAt = this.#openSeconds;
    return `r${this.#sign('turn', this.#openSeconds, key, mine.seconds)}`;
  }

  /** True for a ticket that is good, whether its turn has come or not. */
  knows(key: string, ticket: string): boolean {
    return this.#read(key, ticket) !== undefined;
  }

  /**
   * For somebody in line who has just got their final answer without a turn: the door skips their number from now on, and the ticket counts as none.
   */
  leave(key: string, ticket: string | undefined): void {
    const mine = this.#read(key, ticket);
    if (mine && !mine.inTurn && !(mine.number > this.#skip.after && mine.number <= this.#skip.to)) this.#empty.add(mine.number); // The door jumps over those anyway.
  }

  /** Moves the door on, and saves the numbers once a second if they changed. Call it about ten times a second. Never fails. */
  async tick(): Promise<void> {
    const now = this.#now();
    const passed = Math.min(Math.max(now - this.#ticked, 0), 1_000); // Neither a program that was stuck nor a clock that is set lets a crowd in at once.
    this.#ticked = now;
    if (this.#ready && !this.#away) {
      const { perSecond } = this.#around;
      const isBusy = this.#around.isBusy();
      const open = isBusy ? passed * SPEED_WHILE_BUSY : passed;
      if (!isBusy) this.#jump(); // Whoever has one of these numbers after all comes in at once.
      this.#credit += perSecond * open / 1000;
      while (this.#credit >= 1 && this.#door < this.#last) {
        this.#door += 1;
        if (!this.#empty.has(this.#door)) this.#credit -= 1;
      }
      if (this.#door === this.#last) {
        this.#credit = Math.min(this.#credit, Math.max(1, perSecond / 10)); // A quiet time does not add up.
        // Nobody waits, so nobody would stand behind the numbers that this leaves out. After a crash, a large reserve would.
        if (this.#reserved - this.#last > 4 * perSecond) this.#door = this.#last = this.#reserved - this.#reserveFor(0);
      }
      this.#opened += open;
      for (; this.#opened >= 1_000; this.#opened -= 1_000) {
        this.#doors = [...this.#doors, this.#door].slice(-TURN - 1);
        this.#openSeconds += 1;
      }
      this.#empty.forget(this.#doorOneTurnAgo()); // Not earlier, or an emptied number would become a turn as soon as the door has passed it.
    }
    this.#inLine = this.#peopleUpTo(this.#last);
    const changed = !this.#ready || this.#away || this.#door !== this.#savedDoor || this.#renewedAt > this.#savedOpenSeconds || this.#reserved - this.#last < this.#reserveFor(0);
    if (changed && Math.abs(now - this.#savedAt) >= SAVE_EVERY) await this.#save();
  }

  numbers(): Numbers {
    return { door: this.#door, given: this.#last, reserved: this.#reserved, openSeconds: this.#openSeconds };
  }

  /** Leaves out the numbers that nobody has, as soon as nobody known is waiting in front of them. */
  #jump(): void {
    if (this.#door >= this.#skip.after) this.#door = Math.max(this.#door, this.#skip.to);
  }

  #sign(kind: 'queue' | 'turn', count: number, key: string, seconds: number): string {
    return `${count}.${signMessage(kind, this.#around.secret, `${count}.${key}`, seconds)}`;
  }

  /** What is on a ticket, if the ticket is ours, for this key, and at most an hour old: a number in line, or the open second in which a turn was renewed. */
  #check(key: string, ticket = ''): { renewed: boolean; count: number; seconds: number } | undefined {
    const [, mark = '', count = '', signature = '', seconds] = /^(r?)(\d{1,16})\.(t=(\d+),.+)$/.exec(ticket) ?? [];
    const renewed = mark !== '';
    if (!isSigned(renewed ? 'turn' : 'queue', this.#around.secret, Buffer.from(`${count}.${key}`), signature, { maxAge: OLDEST_TICKET, now: this.#now() })) return undefined;
    return { renewed, count: Number(count), seconds: Number(seconds) };
  }

  /** What a ticket stands for, if it is still good. */
  #read(key: string, ticket: string | undefined): Ticket | undefined {
    const mine = this.#check(key, ticket);
    if (!mine || !this.#ready) return undefined;
    if (mine.renewed) return this.#openSeconds - mine.count <= TURN ? { inTurn: true } : undefined;
    // This server never gave out a number above its last one. Believing it would move the end of the line, perhaps out of reach for ever (SEC-046).
    if (mine.count <= this.#doorOneTurnAgo() || mine.count > this.#last || this.#empty.has(mine.count)) return undefined;
    return mine.count <= this.#door ? { inTurn: true } : { inTurn: false, number: mine.count };
  }

  /** The turn of everybody up to this number is over. */
  #doorOneTurnAgo(): number {
    return this.#doors.length > TURN ? this.#doors[0] ?? 0 : 0;
  }

  /** The place of a number in line, without the numbers that nobody has. */
  #place(number: number): number {
    const { after, to } = this.#skip;
    return number <= after ? number : Math.max(after, number - (to - after));
  }

  #wait(number: number, ticket: string): Answer {
    const people = Math.max(this.#peopleUpTo(number), 1);
    return { turn: false, ahead: people - 1, askAgainInSeconds: Math.ceil(Math.min(people / this.#around.perSecond, this.#somePause())), ticket };
  }

  /** How many people stand between the door and this number, with whoever has it. */
  #peopleUpTo(number: number): number {
    return this.#place(number) - this.#place(this.#door) - this.#empty.between(this.#door, number);
  }

  /** From a third of the longest pause to all of it, so that people who came together do not all come back together. On average two thirds, which is why there is a 1.5. */
  #somePause(): number {
    const longest = Math.min(Math.max(1.5 * this.#inLine / ASK_PER_SECOND, LONGEST_PAUSE.atFirst), LONGEST_PAUSE.atMost);
    return longest * (1 + 2 * this.#random()) / 3;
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
        this.#openSeconds = this.#savedOpenSeconds = saved.openSeconds;
        this.#jump();
        this.#ready = true;
      }
      const numbers = { door: this.#door, given: this.#last, reserved: Math.max(this.#reserved, this.#last + this.#reserveFor(this.#used / seconds)), openSeconds: this.#openSeconds };
      this.#used = 0;
      await this.#around.save(numbers);
      this.#reserved = numbers.reserved; // Only now, because after a crash everything above the saved number is given out again.
      this.#savedDoor = numbers.door;
      this.#savedOpenSeconds = numbers.openSeconds;
      if (this.#away) this.#around.tell?.(undefined);
      this.#away = false;
    } catch (error) {
      if (!this.#away) this.#around.tell?.(error);
      this.#away = true;
    }
  }
}

export interface Door {
  /** For the beginning of a request that may end with "busy" before it gets to the door: a good ticket stays good, and a turn is renewed. */
  keepTicket: (request: FastifyRequest, reply: FastifyReply) => void;
  /** True if it is their turn. If not, they have their answer already, and the request must go no further. */
  takeTurn: (request: FastifyRequest, reply: FastifyReply) => Promise<boolean>;
  /** Whoever sent this request gets their final answer without a turn, so their number in line is free. */
  leave: (request: FastifyRequest) => void;
}

/** Opens the room for one server. */
export function openWaitingRoom(app: FastifyInstance, { queue, sales }: Pools, options: QueueOptions): Door {
  const room = new WaitingRoom({
    ...options,
    isBusy: () => sales.waiting >= sales.options.max,
    load: async () => {
      const { rows: [saved] } = await queue.query<Record<keyof Numbers, string>>('SELECT door, given, reserved, open_seconds AS "openSeconds" FROM waiting_room');
      if (!saved) throw new Error('the table waiting_room must have one row');
      return { door: Number(saved.door), given: Number(saved.given), reserved: Number(saved.reserved), openSeconds: Number(saved.openSeconds) };
    },
    // With greatest(), a second server that is ahead of this one does not make every save fail. The two do not share a line, though (0022).
    save: ({ door, given, reserved, openSeconds }) => queue.query(
      'UPDATE waiting_room SET door = greatest(door, $1), given = greatest(given, $2), reserved = greatest(reserved, $3), open_seconds = greatest(open_seconds, $4)', [door, given, reserved, openSeconds]),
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
  app.decorateReply('ticketIfBusy', undefined);
  const read = ({ headers }: FastifyRequest) => [String(headers['idempotency-key']).toLowerCase(), headers[TICKET] as string | undefined] as const;
  return {
    keepTicket: (request, reply) => {
      const [key, ticket] = read(request);
      if (ticket !== undefined && room.knows(key, ticket)) reply.ticketIfBusy = () => room.renew(key, ticket);
    },
    takeTurn: async (request, reply) => {
      const [key, ticket] = read(request);
      const answer = await room.ask(key, ticket);
      reply.header(TICKET, answer.ticket); // On every answer from here on, so that nobody who repeats a request loses their place.
      if (answer.turn) {
        reply.ticketIfBusy = () => room.renew(key, answer.ticket);
        return true;
      }
      const { ahead, askAgainInSeconds } = answer;
      await reply.code(202).header('retry-after', String(askAgainInSeconds)).send({ status: 'queued', ahead, askAgainInSeconds, ticket: answer.ticket });
      return false;
    },
    leave: (request) => { room.leave(...read(request)); },
  };
}
