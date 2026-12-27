# guardrails hook

One Claude Code hook for every project. Policy is per project, in `<project>/.agents/guardrails.config.json` (see `config.example.json`). Without a config only the global rules apply: destructive git (reset --hard, clean, force push, branch -D, worktree remove --force, checkout/restore/switch that discards work) and reading or naming `.env` files. Also refused: a fetching command (curl, wget, python, node, Invoke-WebRequest, ...) that names youtube.com, youtu.be or youtube-nocookie.com; use the official data interface on googleapis.com. A link in text, a commit or a test passes. An address read from a file is not seen; python or node code run from the command line that only writes such a link is refused too.

PowerShell spellings of an env-file read are refused like the other shell's. A script that opens an env file itself, given its name as an argument or a variable, is outside what a command hook can see.

Config adds: protected branches and which worktree folder names may push or merge, forbidden edit paths, a test-edit deny (allow list in the env var named by `testEditAllowEnv`), per-worktree port rules, and a Stop gate (typecheck and changed tests).

Install: copy `guardrails.mjs` into the project (pinned, never edited in the copy), add the config, and register it in `.claude/settings.json` for PreToolUse (Bash, PowerShell, Read, Grep, Edit, Write, MultiEdit, NotebookEdit) and Stop. Test: `node --test hooks/guardrails/guardrails.test.mjs`.

It fails open (bad JSON, bad config, crash) and only ever adds blocks.
