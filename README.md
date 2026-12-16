# agent-tools

Small, dependency-free skills for AI coding agents. No secrets belong in this repository.

## Contents

| Path | What it is |
|---|---|
| `muse-inbox/` | A task inbox that lets Claude Code hand safe, allow-listed tasks to Meta Muse: a Cloudflare Worker with D1, serving MCP over HTTPS, with every task kind denied unless allow-listed. Moved here from `j172/muse-inbox` with its full history. See `muse-inbox/README.md`; deploy it from that folder with wrangler. |
| `incident-inbox/` | An incident ticket inbox: a Cloudflare Worker with D1 that a site's self-checks and deploy workflow post incidents to, so incident tickets live off the PC. It uses per-sender bearer tokens and is built like muse-inbox. Moved here from `j172/incident-inbox` with its full history. Deploy it from that folder with wrangler. |
| `claude-clean/` | A one-command cleanup of local Claude Code sessions on Windows: it stops orphaned or duplicate claude.exe processes and deletes the transcripts of sessions that have ended, keeping memory. Moved here from `j172/claude-clean` with its full history. See `claude-clean/README.md`. |
| `skills/council/SKILL.md` | A project-neutral skill for reviewing a decision with several independent voices (researcher, logician, contrarian, optional topic expert) and producing consensus, disagreement and a decision. |

## council skill

Copy `skills/council/` into the skills folder of your agent tool. Edit it only here, then re-copy; do not edit local copies.

## License

MIT. See `LICENSE`.
