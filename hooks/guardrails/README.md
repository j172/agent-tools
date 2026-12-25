# guardrails hook

One Claude Code hook for every project. Policy is per project, in `<project>/.agents/guardrails.config.json` (see `config.example.json`). Without a config only the global rules apply: destructive git (reset --hard, clean, force push, branch -D, worktree remove --force, checkout/restore/switch that discards work) and reading or naming `.env` files.

Config adds: protected branches and which worktree folder names may push or merge, forbidden edit paths, a test-edit deny (allow list in the env var named by `testEditAllowEnv`), per-worktree port rules, and a Stop gate (typecheck and changed tests).

Test-edit deny: a test (`*.test.*` / `*.spec.*`, any folder) is **existing once it is on `origin/main`** as last fetched (nothing is fetched by the hook). Existing tests are locked: also when deleted here, renamed or copied from main, reached through a link or another worktree, or newer on main than on this branch. If `origin/main` cannot be read, the edit is stopped; a file outside any repository is free. A new test may be corrected by its author, never by asking less; the hook prints its name so the report can name it. Not covered (the earlier tracked-file rule did not cover these either): changes made by shell commands, and a test moved to a non-test name, which is then an ordinary file.

A moved test stays locked: while a test that the branch had at its **merge base** with `origin/main` is missing from `HEAD` or the working tree, and is not on the allow list, no test file may be edited, and the message names it. A branch that is only behind main, a removal or rename that came from main (also in a merge not yet committed) and a sparse checkout do not count.

Install: copy `guardrails.mjs` into the project (pinned, never edited in the copy), add the config, and register it in `.claude/settings.json` for PreToolUse (Bash, PowerShell, Read, Grep, Edit, Write, MultiEdit, NotebookEdit) and Stop. Test: `node --test hooks/guardrails/guardrails.test.mjs hooks/guardrails/guardrails.lock.test.mjs hooks/guardrails/guardrails.moved.test.mjs`.

It fails open (bad JSON, bad config, crash) and only ever adds blocks, except that the test lock stops an edit when git cannot tell whether the test is on main.
