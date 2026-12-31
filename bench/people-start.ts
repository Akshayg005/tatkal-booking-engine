// One program that plays a part of the crowd, in a container of its own. bench/rush.ts starts it, and reads what it prints.
import { play, type Plan } from './people.ts';
import { writeReport } from './report-lines.ts';

writeReport(await play(JSON.parse(process.env.PLAN ?? '') as Plan), (text) => process.stdout.write(text));
