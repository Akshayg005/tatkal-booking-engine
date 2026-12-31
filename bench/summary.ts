// Turns what the people of the rush saw into numbers.
import type { Report, Sent, Visit } from './people.ts';

const LATE = 50; // Milliseconds.

/** The value that this share (in %) of the values does not exceed. 0 is the lowest, 100 the highest. */
export function percentile(values: number[], share: number): number {
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.max(0, Math.ceil(sorted.length * share / 100) - 1)] ?? NaN;
}

export interface Times { count: number; p50: number; p95: number; p99: number; highest: number }
export const timesOf = (values: number[]): Times => ({
  count: values.length, p50: percentile(values, 50), p95: percentile(values, 95), p99: percentile(values, 99), highest: percentile(values, 100),
});

export interface Summary {
  requests: number;
  /** For each kind of answer by itself. Quick refusals would otherwise make the slow successes look good. */
  kinds: ({ what: Sent['what']; kind: string } & Times)[];
  /** Hold requests that got what they asked for: a berth, a place in line, or a clear "sold out". */
  served: Times;
  /** Those of them that were let in, and those that the server answered from memory at once. The target is about the first. */
  admitted: Times;
  fromMemory: Times;
  /** The first second in which more people heard "sold out" than got a berth, and the requests of those let in that were due before and after it began. The search has more to do then. */
  fullAfter: number | undefined;
  beforeFull: Times;
  afterFull: Times;
  ended: Record<string, number>; // How the visits ended.
  /** From arrival to final answer, only for those who got one. */
  visits: Times;
  /** How long people stood in line in the waiting room, only for those who had to and were let in. */
  line: Times;
  /** The same two for those who want the quiet train. They are in the numbers above as well. */
  elsewhere: { visits: Times; line: Times };
  lateShare: number; // The share of requests that the tool sent more than 50 ms late.
  late: Times;
  unreadShare: number; // The share of answers that may have lain unread for more than 50 ms.
  unread: Times;
  counts: boolean; // False if the tool was too late, with sending or with reading, to believe the numbers.
  /** For each second of the run. */
  seconds: { second: number; sent: number; served: number; 'from memory': number; queued: number; refused: number; failed: number; p99: number; /** Of the answers "you are in line". They need no database, so if they are slow too, the server itself was. */ queuedP99: number }[];
}

export function summarize(reports: Report[], secondsPerRow: number): Summary {
  const sent = reports.flatMap((report) => report.sent);
  const visits = reports.flatMap((report) => report.visits);
  const groups = Map.groupBy(sent, ({ what, kind }) => `${what} ${kind}`);
  const isServed = ({ what, kind }: Sent) => what === 'hold' && (kind === '201' || kind === '201 waiting' || kind === '409 sold_out');
  const isRefused = ({ kind }: Sent) => kind === '503 busy' || kind === '409 just_sold';
  const held = ({ kind }: Sent) => kind === '201';
  const served = sent.filter(isServed);
  const admitted = served.filter(({ fromMemory }) => !fromMemory);
  const perSecond = [...Map.groupBy(served, ({ at }) => Math.floor(at / 1_000))].sort(([a], [b]) => a - b);
  const fullAfter = perSecond.find(([, group]) => group.filter(held).length * 2 < group.length)?.[0];
  const isBefore = ({ at }: Sent) => fullAfter === undefined || at < fullAfter * 1_000;
  const lateShare = sent.filter(({ late }) => late > LATE).length / sent.length;
  const unreadShare = sent.filter(({ unread }) => unread > LATE).length / sent.length;
  const isDone = ({ ended }: Visit) => ended !== 'no final answer' && ended !== 'gave up in line';
  const timesOfVisits = (some: Visit[]) => ({ visits: timesOf(some.filter(isDone).map(({ took }) => took)), line: timesOf(some.flatMap(({ line }) => line ?? [])) });
  const rows = Map.groupBy(sent.filter(({ what }) => what === 'hold'), ({ at }) => Math.floor(at / 1_000 / secondsPerRow));
  return {
    requests: sent.length,
    kinds: [...groups.values()].map((group) => ({ what: group[0]?.what ?? 'hold', kind: group[0]?.kind ?? '', ...timesOf(group.map(({ took }) => took)) }))
      .sort((a, b) => a.what.localeCompare(b.what) || b.count - a.count),
    served: timesOf(served.map(({ took }) => took)),
    admitted: timesOf(admitted.map(({ took }) => took)),
    fromMemory: timesOf(served.filter(({ fromMemory }) => fromMemory).map(({ took }) => took)),
    fullAfter,
    beforeFull: timesOf(admitted.filter(isBefore).map(({ took }) => took)),
    afterFull: timesOf(admitted.filter((each) => !isBefore(each)).map(({ took }) => took)),
    ended: Object.fromEntries([...Map.groupBy(visits, ({ ended }) => ended)].map(([ended, group]) => [ended, group.length])),
    ...timesOfVisits(visits),
    elsewhere: timesOfVisits(visits.filter(({ elsewhere }) => elsewhere)),
    lateShare,
    late: timesOf(sent.map(({ late }) => late)),
    unreadShare,
    unread: timesOf(sent.map(({ unread }) => unread)),
    counts: lateShare <= 0.01 && unreadShare <= 0.01,
    seconds: [...rows].sort(([a], [b]) => a - b).map(([row, group]) => {
      const allServed = group.filter(isServed);
      const served = allServed.filter(({ fromMemory }) => !fromMemory);
      const refused = group.filter(isRefused).length;
      const inLine = group.filter(({ kind }) => kind === '202 queued');
      const queued = inLine.length;
      return { second: row * secondsPerRow, sent: group.length, served: served.length, 'from memory': allServed.length - served.length, queued, refused, failed: group.length - allServed.length - queued - refused, p99: percentile(served.map(({ took }) => took), 99), queuedP99: percentile(inLine.map(({ took }) => took), 99) };
    }),
  };
}
