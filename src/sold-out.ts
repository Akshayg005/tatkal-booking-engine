import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { FREE_BERTHS, type Journey, type NewBooking } from './bookings.ts';
import { Busy } from './db.ts';

const GOOD_FOR = 2_000; // Milliseconds from the start of the search.
const WANTED_FOR = 40_000; // Milliseconds after the last question. The waiting room sends people away for 30 seconds at most, and nobody comes back at that very moment.
export const MOST = 200; // Journeys.
const LONGEST_WAIT = 500; // Milliseconds until a question about keys must have begun.

type Wanted = Pick<NewBooking, 'train' | 'date' | 'class' | 'from' | 'to'>;
/** What the search needs to know about a journey in one class. */
export type Place = Journey & Pick<Wanted, 'train' | 'class'>;
interface Watched { place: Place; askedAt: number; searchedAt: number; soldOut: boolean }

interface Surroundings {
  /** Says for each of them whether no berth is free. */
  search: (places: Place[]) => Promise<boolean[]>;
  tell?: (problem: unknown) => void; // Called when searching begins to fail, and without a problem when it works again.
  now?: () => number;
}

/** Remembers for a moment which journeys are sold out, and never that something is free (0023). It searches by itself, once for everybody who asks. */
export class SoldOut {
  readonly #around: Surroundings;
  readonly #now: () => number;
  readonly #watched = new Map<string, Watched>(); // Whoever was asked about last comes last.
  #searching = false;
  #failed = false;

  constructor(around: Surroundings) {
    this.#around = around;
    this.#now = around.now ?? (() => performance.now());
  }

  get size(): number {
    return this.#watched.size;
  }

  now(): number {
    return this.#now();
  }

  /** True if this was sold out a moment ago. */
  has(wanted: Wanted): boolean {
    const name = nameOf(wanted);
    const watched = this.#watched.get(name);
    if (!watched) return false;
    watched.askedAt = this.#now();
    this.#watched.delete(name);
    this.#watched.set(name, watched);
    return watched.soldOut && watched.askedAt - watched.searchedAt < GOOD_FOR;
  }

  /** Somebody whose turn it was has found nothing, in a search that started at this moment. From now on, this journey is watched. */
  learn(wanted: Wanted, place: Place, searchedAt: number): void {
    const name = nameOf(wanted);
    const before = this.#watched.get(name);
    if (before && before.searchedAt >= searchedAt) return;
    this.#watched.delete(name);
    this.#watched.set(name, { place, askedAt: this.#now(), searchedAt, soldOut: true });
    const [oldest] = this.#watched.keys();
    if (this.#watched.size > MOST && oldest !== undefined) this.#watched.delete(oldest);
  }

  /** Searches for all journeys that somebody still wants. Call it about once a second. Never fails. */
  async tick(): Promise<void> {
    if (this.#searching) return;
    const searchedAt = this.#now();
    for (const [name, { askedAt }] of this.#watched) if (searchedAt - askedAt >= WANTED_FOR) this.#watched.delete(name);
    const all = [...this.#watched.values()];
    if (all.length === 0) return;
    this.#searching = true;
    try {
      const soldOut = await this.#around.search(all.map(({ place }) => place));
      // What a buyer has found meanwhile is newer. It made an entry of its own, so this does not touch it.
      for (const [i, watched] of all.entries()) Object.assign(watched, { searchedAt, soldOut: soldOut[i] === true });
      if (this.#failed) this.#around.tell?.(undefined);
      this.#failed = false;
    } catch (error) { // The old answers lapse by themselves.
      if (!this.#failed) this.#around.tell?.(error);
      this.#failed = true;
    } finally {
      this.#searching = false;
    }
  }
}

/** None of the parts can contain a slash. The route has checked that. */
function nameOf({ train, date, class: kind, from, to }: Wanted): string {
  return [train, date, kind, from, to].join('/');
}

/** Opens the memory for one server. */
export function openSoldOut(app: FastifyInstance, pool: Pool): SoldOut {
  const memory = new SoldOut({
    search: (places) => findSoldOut(pool, places),
    tell: (problem) => {
      if (problem === undefined) app.log.info('the server can search for sold-out journeys again');
      else app.log.error({ err: problem }, 'the server cannot search for sold-out journeys, so everybody goes through the door');
    },
  });
  let timer: NodeJS.Timeout | undefined;
  app.addHook('onReady', (done) => { timer = setInterval(() => void memory.tick(), 1_000).unref(); done(); });
  app.addHook('onClose', (_app, done) => { clearInterval(timer); done(); });
  return memory;
}

/** Looks for a free berth for each of these, exactly as a sale does, and books nothing. */
export async function findSoldOut(pool: Pool, places: Place[]): Promise<boolean[]> {
  const { rows } = await pool.query<{ soldOut: boolean }>(`
    SELECT NOT EXISTS (SELECT ${FREE_BERTHS({ run: 'w.run', train: 'w.train', class: 'w.class', from: 'w.from_stop', to: 'w.to_stop' })}) AS "soldOut"
    FROM unnest($1::integer[], $2::text[], $3::text[], $4::integer[], $5::integer[]) WITH ORDINALITY AS w (run, train, class, from_stop, to_stop, n)
    ORDER BY w.n`,
  [places.map(({ runId }) => runId), places.map(({ train }) => train), places.map((place) => place.class), places.map(({ fromStop }) => fromStop), places.map(({ toStop }) => toStop)]);
  return rows.map(({ soldOut }) => soldOut);
}

/** Says of one key whether it was found, with as few questions as possible: whoever comes while one is running shares the next one. So no question began before everybody in it had asked (I3). */
export function lookForKeys(find: (keys: string[]) => Promise<Set<string>>): (key: string) => Promise<boolean> {
  let next: { keys: Set<string>; found: Promise<Set<string>> } | undefined;
  let running: Promise<unknown> = Promise.resolve();
  const begin = async (keys: Set<string>) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([running, new Promise((_resolve, reject) => { timer = setTimeout(() => { reject(new Busy()); }, LONGEST_WAIT); })]);
    } finally {
      clearTimeout(timer);
      next = undefined; // Whoever comes from now on needs a new question.
    }
    const question = find([...keys]);
    running = question.catch(() => undefined);
    return question;
  };
  return async (key) => {
    if (!next) {
      const keys = new Set<string>();
      next = { keys, found: begin(keys) };
    }
    const { keys, found } = next;
    keys.add(key);
    return (await found).has(key);
  };
}
