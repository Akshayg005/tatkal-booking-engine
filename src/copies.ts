import { isDeepStrictEqual } from 'node:util';
import type { Booking, BookingRefusal, NewBooking } from './bookings.ts';
import { Busy } from './db.ts';

type Result = Booking | BookingRefusal;

/** The copies of one request that are here right now. All of them carry the same key. */
export class Copies {
  now = 0;
  came = 0; // Since the first of these.
  #shared: { wanted: NewBooking; copies: number; result: Promise<Result> } | undefined;

  /** True if no other copy is here that could still get a berth. */
  get isAlone(): boolean {
    return this.now === 1;
  }

  /**
   * Books, or waits for the copy that is booking already. So one key never uses more than one connection, and all copies get the same answer (0023).
   * Across several servers, only the rules in the database do that (0015).
   */
  async book(wanted: NewBooking, book: () => Promise<Result>): Promise<Result> {
    const shared = this.#shared;
    if (!shared) return this.#start(wanted, book);
    shared.copies += 1;
    const result = await shared.result;
    const isSame = isDeepStrictEqual(journeyAndName(wanted), journeyAndName(shared.wanted));
    if (typeof result !== 'string') return isSame ? result : 'key_reused';
    if (isSame && Boolean(wanted.waitlist) === Boolean(shared.wanted.waitlist)) return result;
    throw new Busy(); // That refusal was for something else, so they have to ask again.
  }

  #start(wanted: NewBooking, book: () => Promise<Result>): Promise<Result> {
    const shared = { wanted, copies: 1, result: book() };
    this.#shared = shared;
    shared.result = shared.result
      // A copy that does not share this try, such as one that is held up at the door, may still get a berth. Then nobody may hear "sold out" (I3).
      .then((result) => result === 'sold_out' && this.now > shared.copies ? 'just_sold' : result)
      .finally(() => { this.#shared = undefined; });
    return shared.result;
  }
}

const journeyAndName = ({ train, date, class: berthClass, from, to, passengerName }: NewBooking) => [train, date, berthClass, from, to, passengerName];

/** The requests that the server is working on, by their key, from their arrival until their answer is ready (0023). */
export class Working {
  readonly #requests = new Map<string, Copies>();

  async on<T>(key: string, work: (copies: Copies) => Promise<T>): Promise<T> {
    const copies = this.#requests.get(key) ?? new Copies();
    this.#requests.set(key, copies);
    copies.now += 1;
    copies.came += 1;
    try {
      return await work(copies);
    } finally {
      copies.now -= 1;
      if (copies.now === 0) this.#requests.delete(key);
    }
  }
}
