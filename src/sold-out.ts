import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { TAKEN, type Journey, type NewBooking } from './bookings.ts';
import { Busy, isTooSlow } from './db.ts';

const GOOD_FOR = 2_000; // Milliseconds from the start of the search.
const WANTED_FOR = 70_000; // Milliseconds after the last question. The waiting room sends people away for 60 seconds at most, and nobody comes back at that very moment.
export const MOST = 200; // Journeys.
const TIME_FOR_A_ROUND = 500; // Milliseconds after which no further search begins.
const REST = 10_000; // Milliseconds until a run whose search was too slow is searched again.
const LONGEST_WAIT = 500; // Milliseconds until a question about keys must have begun.

type Wanted = Pick<NewBooking, 'train' | 'date' | 'class' | 'from' | 'to'>;
/** What the search needs to know about a journey in one class. */
export type Place = Journey & Pick<Wanted, 'train' | 'class'>;
interface Watched { place: Place; askedAt: number; searchedAt: number; soldOut: boolean }

interface Surroundings {
  /** Says for each of these whether no berth is free. All of them are on one run. */
  search: (places: Place[]) => Promise<boolean[]>;
  tell?: (problem: unknown) => void; // Called when searching begins to fail, and without a problem when it works again.
  now?: () => number;
}

/** Remembers for a moment which journeys are sold out, and never that something is free (0023). It searches by itself, once for everybody who asks. */
export class SoldOut {
  readonly #around: Surroundings;
  readonly #now: () => number;
  readonly #watched = new Map<string, Watched>(); // Whoever was asked about last comes last.
  readonly #resting = new Map<number, number>(); // Runs whose last search was too slow, and when they may be searched again.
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

  /** Searches for all journeys that somebody still wants, one run after the other. Call it about once a second. Never fails. */
  async tick(): Promise<void> {
    if (this.#searching) return;
    const start = this.#now();
    for (const [name, { askedAt }] of this.#watched) if (start - askedAt >= WANTED_FOR) this.#watched.delete(name);
    const runs = new Map<number, Watched[]>();
    for (const watched of [...this.#watched.values()].reverse()) runs.set(watched.place.runId, [...runs.get(watched.place.runId) ?? [], watched]);
    for (const runId of this.#resting.keys()) if (!runs.has(runId)) this.#resting.delete(runId);
    if (runs.size === 0) return;
    this.#searching = true;
    try {
      await this.#searchAll(runs, start);
      if (this.#failed && this.#resting.size === 0) this.#around.tell?.(undefined);
      this.#failed = this.#resting.size > 0;
    } catch (error) { // The old answers lapse by themselves.
      this.#tell(error);
    } finally {
      this.#searching = false;
    }
  }

  async #searchAll(runs: Map<number, Watched[]>, start: number): Promise<void> {
    const wasSlow = (runId: number) => Number(this.#resting.has(runId));
    for (const [runId, journeys] of [...runs].sort(([a], [b]) => wasSlow(a) - wasSlow(b))) {
      if (start < (this.#resting.get(runId) ?? start)) continue;
      const searchedAt = this.#now();
      if (searchedAt - start >= TIME_FOR_A_ROUND) return;
      try {
        const soldOut = await this.#around.search(journeys.map(({ place }) => place));
        // What a buyer has found meanwhile is newer. It made an entry of its own, so this does not touch it.
        for (const [i, watched] of journeys.entries()) Object.assign(watched, { searchedAt, soldOut: soldOut[i] === true });
        this.#resting.delete(runId);
      } catch (error) {
        if (!isTooSlow(error)) throw error;
        this.#tell(error);
        this.#resting.set(runId, this.#now() + REST);
      }
    }
  }

  #tell(error: unknown): void {
    if (!this.#failed) this.#around.tell?.(error);
    this.#failed = true;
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
      else app.log.error({ err: problem }, 'the server cannot search for sold-out journeys, so some or all buyers go through the door');
    },
  });
  let timer: NodeJS.Timeout | undefined;
  app.addHook('onReady', (done) => { timer = setInterval(() => void memory.tick(), 1_000).unref(); done(); });
  app.addHook('onClose', (_app, done) => { clearInterval(timer); done(); });
  return memory;
}

/**
 * Says for each of these journeys on one run whether a sale would find no berth, and books nothing. It reads the bookings of the run only once, because looking for each
 * journey by itself takes too long on a long train (SEC-050). Berths with the same parts taken count once. Without MATERIALIZED, PostgreSQL would go through all berths
 * again for each journey.
 */
export async function findSoldOut(pool: Pool, places: Place[]): Promise<boolean[]> {
  const [first] = places;
  if (!first) return [];
  const { rows } = await pool.query<{ soldOut: boolean }>(`
    WITH taken AS (
      SELECT k.berth_id, range_agg(k.segments) AS parts ${TAKEN('$1')} GROUP BY k.berth_id
    ), berth AS MATERIALIZED (
      SELECT DISTINCT b.class, t.parts FROM berths b LEFT JOIN taken t ON t.berth_id = b.id WHERE b.train_number = $2 AND b.class = ANY ($3)
    )
    SELECT NOT EXISTS (
      SELECT FROM berth b WHERE b.class = w.class AND (b.parts IS NULL OR NOT b.parts && int4range(w.from_stop, w.to_stop))
    ) AS "soldOut"
    FROM unnest($3::text[], $4::integer[], $5::integer[]) WITH ORDINALITY AS w (class, from_stop, to_stop, n)
    ORDER BY w.n`,
  [first.runId, first.train, places.map((place) => place.class), places.map(({ fromStop }) => fromStop), places.map(({ toStop }) => toStop)]);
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
