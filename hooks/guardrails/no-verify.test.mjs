// The commit and push checks must not be skipped (owner 2026-12-24). Run: node --test no-verify.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, skipsGitHooks } from './guardrails.mjs';

test('refused: every spelling that skips the checks', () => {
  for (const c of [
    'git commit --no-verify', 'git commit -m "x" --no-verify', 'git commit -n -m x', 'git commit -nm "x y"', 'git commit -anm x', 'git commit -am "x" -n', 'git commit --no-veri -m x', 'git commit "--no-verify" -m x',
    'git push --no-verify', 'git push origin lane --no-verify', 'git push --no-verify -u origin HEAD', 'git -C C:/x commit --no-verify', 'git -c user.name=x commit -n', 'git --git-dir=x push --no-verify',
    'cd a && git commit --no-verify', 'git add -A; git commit -n -m x', 'git status\ngit push --no-verify', 'FOO=1 git commit -n', 'rtk git commit --no-verify', 'git.exe commit --no-verify', '"C:/Program Files/Git/bin/git.exe" push --no-verify',
    'git commit \\\n  --no-verify -m x', 'git commit `\n  --no-verify', 'git commit -m x 2>&1 --no-verify', 'bash -c "git commit --no-verify -m x"', "bash -lc 'git push --no-verify'", 'pwsh -Command "git commit -n"', 'cmd /c git push --no-verify', '(git commit -n)',
    'git commit -m "it\'s done; really" --no-verify', 'git commit -S -n -m x', 'git commit -m "$(cat <<\'EOF\'\nx\nEOF\n)" --no-verify',
  ]) { assert.equal(skipsGitHooks(c), true, c); assert.match(check('Bash', { command: c }) ?? '', /no-verify|force/, c); }
  assert.match(check('PowerShell', { command: 'git commit --no-verify' }) ?? '', /no-verify/);
});

test('allowed: ordinary commits and pushes, dry runs, and texts that only speak of it', () => {
  for (const c of [
    'git commit -m x', 'git commit -am "new"', 'git commit --amend --no-edit', 'git push -u origin lane', 'git push -n origin lane', 'git push --dry-run', 'git commit -m "never use --no-verify"', 'git commit -m "--no-verify"', 'git commit -m -n',
    'git commit -F notes-n.txt', 'git commit -mnew', 'git commit -uno -m x', 'git commit -Snkey -m x', 'git commit --author "n -n" -m x', 'git commit --message --no-verify', 'git commit -m x -- -n', 'git commit --verbose -v -m x', 'git log -n 5', 'git log --grep="--no-verify"',
    'grep -rn -- "--no-verify" docs', 'rg "git commit --no-verify" docs', 'echo "git push --no-verify is blocked"', 'git merge --no-ff x', 'git commit -m x && head -n 3 a', 'git push origin lane; tail -n 5 log', 'git commit -m x | tail -n 1',
    'git commit -m "$(cat <<\'EOF\'\nfix: a\n\nsays --no-verify (git commit -n)\nEOF\n)"',
  ]) assert.equal(skipsGitHooks(c), false, c);
});

test('the hook itself stops the call with exit code 2', () => {
  const run = (command) => spawnSync(process.execPath, [fileURLToPath(new URL('./guardrails.mjs', import.meta.url))], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: 'C:/x' }), encoding: 'utf8' });
  assert.equal(run('git push --no-verify').status, 2);
  assert.equal(run('git push origin lane').status, 0);
});

test('allowed: text bodies that mention it (heredoc, here-string); refused: a real one beside such a text', () => {
  for (const c of [
    "cat > note.md <<'EOF'\nThe guard stops\ngit commit --no-verify\nand git push --no-verify\nEOF", "git commit -F - <<'EOF'\nfix: guard\n\ngit commit --no-verify is refused\nEOF", "gh pr create --title x --body-file - <<'EOF'\ngit push --no-verify\nEOF\ngit push origin lane",
    "git commit -m @'\nit doesn't allow\ngit push --no-verify; ever\n'@", 'git commit -m @"\r\nsays "git push --no-verify"\r\n"@', "cat <<-EOF > a.md\n\tgit commit -n\n\tEOF", "cat > empty.md <<EOF\nEOF",
  ]) assert.equal(skipsGitHooks(c), false, c);
  for (const c of [
    "git commit --no-verify -F - <<'EOF'\ntext\nEOF", "git commit -F - <<'EOF' --no-verify\ntext\nEOF", "cat > a <<'EOF' && git commit -n -m x\ntext\nEOF", "cat > a <<'EOF'\ntext\nEOF\ngit push --no-verify", "git commit -m @'\nit's text\n'@ --no-verify",
  ]) assert.equal(skipsGitHooks(c), true, c);
});
