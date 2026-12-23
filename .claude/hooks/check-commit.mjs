// PreToolUse hook: runs the tests before any `git commit`, from the Bash or PowerShell tool.
// Exit 2 blocks the commit. Any other failure code would let it through, so errors also exit 2.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Matches `git commit` with global options in between, such as `git -C dir commit`.
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])+`;
const GIT_COMMIT = new RegExp(
  String.raw`\bgit(?:\.exe)?["']?(?:\s+(?:-[cC]\s+${VALUE}|--?[a-z]${VALUE}))*\s+commit(?![-\w])`, 'i');

function block(reason) {
  console.error(`Commit blocked: ${reason}`);
  process.exit(2);
}

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (!GIT_COMMIT.test(input.tool_input?.command ?? '')) process.exit(0);

  const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd;
  const packageFile = path.join(root, 'package.json');
  if (!existsSync(packageFile)) process.exit(0); // Before Gate 0 there is nothing to test.

  const scripts = JSON.parse(readFileSync(packageFile, 'utf8')).scripts ?? {};
  if (!scripts.test) block('package.json has no "test" script.');

  const run = spawnSync('npm run --silent test', {
    cwd: root, shell: true, encoding: 'utf8', timeout: 540_000, maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0) {
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}${run.error?.message ?? ''}`;
    block(`the tests failed.\n${output.slice(-4000)}`);
  }
} catch (error) {
  block(`the check-commit hook could not run: ${error.message}`);
}
