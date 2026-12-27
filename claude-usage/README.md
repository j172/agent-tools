# claude-usage

Shows how much of your AI plan is used without opening a web page: Claude's 5-hour and weekly limits, and the Antigravity quota if you use `agy`.

- `statusline.mjs` is a Claude Code [status-line command](https://code.claude.com/docs/en/statusline). It saves the `rate_limits` numbers Claude Code passes to it in `~/.claude/usage-status.json` and shows them in the status bar. Nothing else from its input is kept.
- `usage.mjs` reads that file and runs `agy usage --json`.

## Needs

Node 22 or newer, no dependencies. The Claude numbers need a claude.ai subscription, and they appear only after the first reply of a session.

## Use

In `~/.claude/settings.json`:

```json
{ "statusLine": { "type": "command", "command": "node /path/to/claude-usage/statusline.mjs" } }
```

Then:

```
node usage.mjs            # or --json, --no-agy, --no-claude
```

A reading older than 2 hours is marked stale.

## Settings

Optional. Copy `config.example.json` to `~/.claude/claude-usage.config.json`, or name a file with `--config` or `CLAUDE_USAGE_CONFIG`.

| Key | Meaning | Left out |
|---|---|---|
| `timeZone` | time zone of the printed times | the PC's own |
| `timeLabel` | text after each time | the `timeZone` value |

## Test

```
node --test claude-usage.test.mjs
```

## Remove

Take `statusLine` out of `settings.json`, delete this folder, `~/.claude/usage-status.json` and the config file.

## Licence

MIT, see `../LICENSE`.
