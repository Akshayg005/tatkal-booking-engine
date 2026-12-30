// Reads a profile of Node (from "npm run rush -- --profile folder") and says where the server's thread spent its time.
//   node bench/profile.ts folder/file.cpuprofile
import { readFile } from 'node:fs/promises';

interface Call { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }
interface Profile { nodes: Call[]; samples: number[]; timeDeltas: number[] }

const [file] = process.argv.slice(2);
if (file === undefined) throw new Error('name the file with the profile');
const { nodes, samples, timeDeltas } = JSON.parse(await readFile(file, 'utf8')) as Profile;

/** Whose code it is: ours, a package, or Node itself. */
function ownerOf({ functionName, url }: Call['callFrame']): string {
  if (functionName === '(idle)') return 'idle';
  if (functionName === '(garbage collector)') return 'cleaning up memory';
  const [, name] = /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(url) ?? [];
  return name ?? (url.startsWith('node:') || url === '' ? 'Node' : `our code: ${url.replace(/.*\/app\//, '')}`);
}

const time = new Map<number, number>();
samples.forEach((id, index) => { time.set(id, (time.get(id) ?? 0) + (timeDeltas[index] ?? 0) / 1_000); });
const owners = new Map<string, number>();
const functions = new Map<string, number>();
for (const { id, callFrame } of nodes) {
  const own = time.get(id) ?? 0;
  const owner = ownerOf(callFrame);
  owners.set(owner, (owners.get(owner) ?? 0) + own);
  if (owner !== 'idle') functions.set(`${callFrame.functionName || '(no name)'}  ${owner}`, (functions.get(`${callFrame.functionName || '(no name)'}  ${owner}`) ?? 0) + own);
}
const idle = owners.get('idle') ?? 0;
owners.delete('idle');
const busy = [...owners.values()].reduce((sum, each) => sum + each, 0);
const show = (entries: Map<string, number>, most: number) => console.table([...entries].sort(([, a], [, b]) => b - a).slice(0, most).map(([what, spent]) => ({ what, 'ms': Math.round(spent), 'of the busy time': `${(spent / busy * 100).toFixed(1)}%` })));
console.log(`Busy for ${(busy / 1_000).toFixed(1)} s, idle for ${(idle / 1_000).toFixed(1)} s. Time inside each function itself:`);
show(owners, 14);
show(functions, 25);
