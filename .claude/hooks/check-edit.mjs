// PostToolUse hook: runs lint and typecheck after Claude edits a code or JSON file.
// Exit 2 sends the errors back to Claude. Does nothing until package.json has the scripts.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd;
  const file = path.resolve(input.cwd ?? root, input.tool_input?.file_path ?? '');
  const relative = path.relative(root, file);
  const outside = relative.startsWith('..') || path.isAbsolute(relative);
  const packageFile = path.join(root, 'package.json');

  if (outside || !/\.(?:[cm]?[jt]s|[jt]sx|json)$/i.test(file) || !existsSync(packageFile)) {
    process.exit(0);
  }

  const scripts = JSON.parse(readFileSync(packageFile, 'utf8')).scripts ?? {};
  const failures = [];
  for (const name of ['lint', 'typecheck']) {
    if (!scripts[name]) continue;
    // A single command string with shell: true, because npm is a .cmd file on Windows.
    const run = spawnSync(`npm run --silent ${name}`, {
      cwd: root, shell: true, encoding: 'utf8', timeout: 50_000,
    });
    if (run.status !== 0) {
      const output = `${run.stdout ?? ''}${run.stderr ?? ''}${run.error?.message ?? ''}`;
      failures.push(`${name} failed after editing ${relative}:\n${output.slice(-4000)}`);
    }
  }
  if (failures.length > 0) {
    console.error(failures.join('\n\n'));
    process.exit(2);
  }
} catch (error) {
  console.error(`check-edit hook could not run: ${error.message}`);
  process.exit(2);
}
