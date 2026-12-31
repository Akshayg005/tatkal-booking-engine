// How a program of the crowd hands over what it saw: one line for each request and each person, and the number of requests as the last line.
// Lists without names, because a million requests would otherwise be a very long text. Writing and reading stand together, so that nothing gets lost in between.
import type { Report, Sent, Visit } from './people.ts';

type SentLine = [Sent['what'], number, number, string, number, number, boolean];
type VisitLine = [number, Visit['ended'], number, number, number, string | null, number | null, boolean];

export function writeReport({ asked, sent, visits }: Report, write: (text: string) => void): void {
  for (const { what, at, late, kind, took, unread, fromMemory = false } of sent) {
    write(`${JSON.stringify([what, at, late, kind, took, unread, fromMemory] satisfies SentLine)}\n`);
  }
  for (const { number, ended, took, tries, asked: at, booking = null, line = null, elsewhere = false } of visits) {
    write(`${JSON.stringify([number, ended, took, tries, at, booking, line, elsewhere] satisfies VisitLine)}\n`);
  }
  write(`${asked}\n`); // Whoever reads this knows then that nothing is missing.
}

export async function readReport(lines: AsyncIterable<string>): Promise<Report> {
  const report: Report = { asked: -1, sent: [], visits: [] };
  for await (const text of lines) {
    const values = JSON.parse(text) as number | SentLine | VisitLine;
    if (typeof values === 'number') report.asked = values;
    else if (isSent(values)) {
      const [what, at, late, kind, took, unread, fromMemory] = values;
      report.sent.push({ what, at, late, kind, took, unread, ...(fromMemory && { fromMemory }) });
    } else {
      const [number, ended, took, tries, asked, booking, line, elsewhere] = values;
      report.visits.push({ number, ended, took, tries, asked, ...(booking !== null && { booking }), ...(line !== null && { line }), ...(elsewhere && { elsewhere }) });
    }
  }
  if (report.asked !== report.sent.length) throw new Error(`a program of the crowd made ${report.asked} requests, but reported ${report.sent.length}`);
  return report;
}

const isSent = (values: SentLine | VisitLine): values is SentLine => typeof values[0] === 'string';
