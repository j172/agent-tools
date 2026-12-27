# trace-check

Reads your local Claude Code session transcripts and counts places where a session may have broken a working rule: a "tests pass" claim with no run, a read of an env or key file, destructive git, a `gh` polling loop, the wrong reply language, a very long context with no handoff, an outbound call without your user agent, a push to main, and "the owner approved" said on another agent's word. The checks are heuristic: a count says where to look, it does not prove anything.

It reads only. It writes `<date>.md`, `<date>.json` and `history.json` into the output folder, with counts and short redacted excerpts. Treat the reports as private all the same: redaction is pattern-based.

## Needs

Node 22 or newer. No dependencies, no network.

## Use

```
cp config.example.json ~/.claude/trace-check.config.json   # then edit it
node trace-check.mjs --days 7
```

Options: `--days`, `--root`, `--out`, `--date`, `--max-gh`, `--include-quarantine`, `--config FILE` (or `TRACE_CHECK_CONFIG`). A config file that was named and cannot be read stops the run.

## Settings

| Key | Meaning | Left out |
|---|---|---|
| `out` | output folder | `~/.claude/trace-check` |
| `userAgent` | text every outbound call must carry | the `ua` check reports nothing |
| `ownHosts` | hosts that need no user agent; `*.example.com` includes subdomains | only this PC |
| `roles`, `folders`, `defaultRole` | which role a session has, from its name, else its project folder (first match; patterns are regular expressions) | every session is `agent` |
| `language.ownerRole` | the role that answers in Chinese or Japanese script; all others in English | no `language` check |
| `mainPushRoles` | roles allowed to push main | no `main-push` check |
| `envReadExemptCommands`, `envReadExemptPaths` | env files that may be read | nothing is exempt |
| `approvalPhrases`, `conditionPhrases`, `decisionReference` | extra patterns for the approval check, for your language and your decision numbers | English phrases only |

## Test

```
node --test trace-check.test.mjs
```

## Remove

Delete this folder, your config file and the output folder. It installs nothing.

## Licence

MIT, see `../LICENSE`.
