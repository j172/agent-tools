# guardrails hook

One Claude Code hook for every project. Policy is per project, in `<project>/.agents/guardrails.config.json` (see `config.example.json`). Without a config only the global rules apply: destructive git (reset --hard, clean, force push, branch -D, worktree remove --force, checkout/restore/switch that discards work) and reading or naming `.env` files.

Config adds: protected branches and which worktree folder names may push or merge, forbidden edit paths, a test-edit deny (allow list in the env var named by `testEditAllowEnv`), per-worktree port rules, and a Stop gate (typecheck and changed tests).

Install: copy `guardrails.mjs` into the project (pinned, never edited in the copy), add the config, and register it in `.claude/settings.json` for PreToolUse (Bash, PowerShell, Read, Grep, Edit, Write, MultiEdit, NotebookEdit) and Stop. Test: `node --test hooks/guardrails/guardrails.test.mjs`.

It fails open (bad JSON, bad config, crash) and only ever adds blocks.
