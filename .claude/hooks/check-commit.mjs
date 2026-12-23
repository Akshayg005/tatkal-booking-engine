// PreToolUse hook: before Claude creates a commit, checks docs/SECURITY.md and runs the tests.
// Exit 2 blocks the command. settings.json also blocks it if this script cannot run at all.
//
// This is an early warning. CI is the real gate, because this hook cannot see everything: it tests the
// files on disk rather than what is staged, always in the main folder, and it does not know Git aliases.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Matches Git commands that create commits, with global options in between, such as `git -C dir commit`.
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])+`;
const MAKES_COMMIT = new RegExp(
  String.raw`\bgit(?:\.exe)?["']?(?:\s+(?:(?:-[cC]|--git-dir|--work-tree)\s+${VALUE}|--?[a-z]${VALUE}))*`
  + String.raw`\s+["']?(?:commit|merge|cherry-pick|revert)(?![-\w])`, 'i');

function block(reason) {
  console.error(`Commit blocked: ${reason}`);
  process.exit(2);
}

/** Titles of the findings that are both open and High or Critical. */
function blockingFindings(ledger) {
  return ledger.replace(/<!--[\s\S]*?-->/g, '').split(/^### /m).slice(1)
    .filter((finding) => /\*\*Severity:\*\*[\s*]*(?:High|Critical)/i.test(finding) && /\*\*Status:\*\*[\s*]*open/i.test(finding))
    .map((finding) => finding.split('\n')[0].trim());
}

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (!MAKES_COMMIT.test(input.tool_input?.command ?? '')) process.exit(0);

  const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd;
  const ledger = path.join(root, 'docs/SECURITY.md');
  const open = existsSync(ledger) ? blockingFindings(readFileSync(ledger, 'utf8')) : [];
  if (open.length > 0) block(`open High or Critical security findings:\n${open.join('\n')}`);

  const packageFile = path.join(root, 'package.json');
  if (!existsSync(packageFile)) process.exit(0);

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
