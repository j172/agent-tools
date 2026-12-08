# incident-inbox

Incident ticket inbox for mall + health (Q1499). Cloudflare Worker + D1 on the free plan, per-identity bearer tokens, built like muse-inbox. Spec: `docs/ops/incident-inbox.md` in the mall repo.

- `POST /incident` (senders `mall`, `health`): `{site, kind, severity, id, consecutive, firstFailedAt, lastSeen, summary}` -> `200 {ok, id, deduped}`; same `id` updates the ticket.
- `POST /heartbeat` (senders): `{site, source, intervalSeconds}`.
- `POST /mcp` (claimers `mallsa`, `hsa`; read-only `routine`): `list_incidents`, `claim_incident`, `resolve_incident`.
- `GET /health` -> `ok`.

Setup: `npm install`; copy `wrangler.example.jsonc` to `wrangler.local.jsonc`; `npx wrangler d1 create incident-inbox`; apply migrations with `--remote`; `npm run deploy`; set the `TOKENS` secret (`mall:<t>,health:<t>,mallsa:<t>,hsa:<t>,routine:<t>`, each token at least 24 chars, all different) with `wrangler secret put`. Never put tokens in files, chat or payloads.
Tests: `npm test`, `npm run typecheck`.

Rotation: `_scratch\incident-inbox\set-tokens.ps1` (PC, run by the owner) regenerates ALL five tokens and resets the Worker secret; afterwards the mall and health host tokens must be re-copied (SA2, ops.env runner, logged in ops-runs.log) and the two session env vars are refreshed by the script itself.
