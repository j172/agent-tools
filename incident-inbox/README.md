# incident-inbox

Incident ticket inbox for mall + health (Q1499). Cloudflare Worker + D1 on the free plan, per-identity bearer tokens, built like muse-inbox. Spec: `docs/ops/incident-inbox.md` in the mall repo.

- `POST /incident` (senders `mall`, `health`): `{site, kind, severity, id, consecutive, firstFailedAt, lastSeen, summary}` -> `200 {ok, id, deduped, status, claimedAt}` (status `open`, `claimed` or `resolved`); same `id` updates the ticket. A report seen after the repair time opens a resolved ticket again (`deduped:false`); an older one does not. After the sender's own `recovered` less than 30 minutes before, it opens again with `deduped:true` (flapping). A time more than 5 minutes ahead counts as now. `recovered:true` in the body resolves the sender's own ticket (unknown id: `404 not_found`, nothing created).
- `POST /heartbeat` (senders): `{site, source, intervalSeconds}`.
- `POST /mcp` (claimers `mallsa`, `hsa`; read-only `routine`): `list_incidents`, `claim_incident`, `resolve_incident`.
- `GET /health` -> `ok`.

Setup: `npm install`; copy `wrangler.example.jsonc` to `wrangler.local.jsonc`; `npx wrangler d1 create incident-inbox`; apply migrations with `--remote`; `npm run deploy`; set the `TOKENS` secret (`mall:<t>,health:<t>,mallsa:<t>,hsa:<t>,routine:<t>`, each token at least 24 chars, all different) with `wrangler secret put`. Never put tokens in files, chat or payloads.
Tests: `npm test`, `npm run typecheck`.

Rotation: regenerate all sender tokens, reset the Worker secret `TOKENS`, then update each sender with its new token.
