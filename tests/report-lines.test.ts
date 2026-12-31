// The programs of the crowd hand their results to the load tool as lines of text. Whatever is lost on the way is missing from every number.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Report } from '../bench/people.ts';
import { readReport, writeReport } from '../bench/report-lines.ts';

const report: Report = {
  asked: 3,
  sent: [
    { what: 'hold', at: 0, late: -0.5, kind: '202 queued', took: 3.2, unread: 1 },
    { what: 'hold', at: 1_000.5, late: 0, kind: '409 sold_out', took: 4, unread: 0, fromMemory: true },
    { what: 'pay', at: 2_000, late: 60, kind: '200', took: 70, unread: 2 },
  ],
  visits: [
    { number: 7, ended: 'held', took: 90, tries: 2, asked: 1_200, booking: '0197-some-id', line: 0 },
    { number: 8, ended: 'waiting', took: 80, tries: 1, asked: 1_300, booking: '42', line: 12.5, elsewhere: true },
    { number: 9, ended: 'no final answer', took: 70, tries: 0, asked: 1_400 },
  ],
};
async function* linesOf(text: string) { for (const line of text.trimEnd().split('\n')) yield await Promise.resolve(line); }
const textOf = (from: Report) => { let text = ''; writeReport(from, (piece) => { text += piece; }); return text; };

test('nothing about a request or a person is lost between a program of the crowd and the load tool', async () => {
  assert.deepEqual(await readReport(linesOf(textOf(report))), report);
});

test('a report that lost a request on the way, or its end, is refused', async () => {
  const lines = textOf(report).trimEnd().split('\n');
  await assert.rejects(readReport(linesOf(lines.toSpliced(1, 1).join('\n'))), /made 3 requests, but reported 2/);
  await assert.rejects(readReport(linesOf(lines.slice(0, -1).join('\n'))), /reported 3/);
});
