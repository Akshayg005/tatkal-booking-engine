// One program that plays a part of the crowd, in a container of its own. bench/rush.ts starts it. It prints one line for each request and each person.
import { play, type Plan } from './people.ts';

const { asked, sent, visits } = await play(JSON.parse(process.env.PLAN ?? '') as Plan);
// Lists without names, because a million requests would otherwise be a very long text.
for (const { what, at, late, kind, took, unread } of sent) process.stdout.write(`${JSON.stringify([what, at, late, kind, took, unread])}\n`);
for (const { number, ended, took, tries, asked: at, booking, line, elsewhere } of visits) process.stdout.write(`${JSON.stringify([number, ended, took, tries, at, booking ?? null, line ?? null, elsewhere ?? false])}\n`);
process.stdout.write(`${asked}\n`); // The last line, so whoever reads this knows that nothing is missing.
