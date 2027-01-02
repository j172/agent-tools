# incident-inbox

Incident ticket inbox for two sites. Cloudflare Worker + D1 on the free plan, per-identity bearer tokens, built like muse-inbox.

- `POST /incident` (senders `mall`, `health`): `{site, kind, severity, id, consecutive, firstFailedAt, lastSeen, summary}` -> `200 {ok, id, deduped, status, claimedAt}` (status `open`, `claimed` or `resolved`); same `id` updates the ticket. A report seen after the repair time opens a resolved ticket again (`deduped:false`); an older one does not. After the sender's own `recovered` less than 30 minutes before, it opens again with `deduped:true` (flapping). A time more than 5 minutes ahead counts as now. `recovered:true` in the body resolves the sender's own ticket (unknown id: `404 not_found`, nothing created).
- `POST /heartbeat` (senders): `{site, source, intervalSeconds}`.
- `POST /mcp` (claimers `mallsa`, `hsa`; read-only `routine`): `list_incidents`, `claim_incident`, `resolve_incident`.
- `GET /health` -> `ok`.

## Watcher finds (`news-find`, `event-find`)

Something to look at, not a fault. Posted like an incident, `severity` must be `normal`, optional `source` (https address). They are left out of `list_incidents` unless `which` is `finds` or `unclaimed_finds`, send no message, and have their own cap of open items. `claim_incident` takes `lane` for them. Before deploying: apply `migrations/0003_find_source.sql` with `--remote`. Way back: deploy the previous commit; the added column stays and is not read (open finds would then show in the incident list until resolved).

Setup: `npm install`; copy `wrangler.example.jsonc` to `wrangler.local.jsonc`; `npx wrangler d1 create incident-inbox`; apply migrations with `--remote`; `npm run deploy`; set the `TOKENS` secret (`mall:<t>,health:<t>,mallsa:<t>,hsa:<t>,routine:<t>`, each token at least 24 chars, all different) with `wrangler secret put`. Never put tokens in files, chat or payloads.
Tests: `npm test`, `npm run typecheck`.

## Page watch (off by default)

Once an hour the Worker reads the official news pages listed in `src/pagewatch.ts` (`PAGES`, one line each, with the site that owns the page; User-Agent `data-research-bot/1.0`, one after another). A new entry naming a second chapter or a release date writes one incident (`kind` stale, `severity` urgent, the page's site) and sends one message with the official link. An empty list, a changed layout, a refusal (403/429, the page is then not asked again) or three unreadable hours write one incident. Nothing is published.

Turning it on (in this order): apply `migrations/0002_page_watch.sql` with `--remote`; type `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` into `wrangler secret put` (without them only the incident is written); set `"vars": { "PAGE_WATCH": "on" }` and `"crons": ["23 * * * *"]` in `wrangler.local.jsonc`; deploy. The purge stays once a day. Off again: remove the variable and restore the daily cron. To ask a refused page again, delete its row in `page_watch`.

Rotation: regenerate all sender tokens, reset the Worker secret `TOKENS`, then update each sender with its new token.
