# mall-clock

A Cloudflare Worker with one cron trigger (`*/5 * * * *`). It runs outside our web host, so it still works when the host is down.

| Job | When | What |
|---|---|---|
| Uptime relay | every 5 minutes | One read of UptimeRobot's monitor list (API v3, read-only key). A monitor turning DOWN sends one Telegram message; turning UP again sends one. Off until `UPTIMEROBOT_API_KEY` is set. |
| Digest | 00:25 and 12:25 UTC (instant), 11:20 UTC (daily) | `workflow_dispatch` of `tg-daily-digest.yml` in the site's repository. The workflow's own GitHub cron stays as the fallback; the script's sent marker stops a double send. |

UptimeRobot stays the only monitor; this Worker does not probe any site. If UptimeRobot's API does not answer, nothing is reported. State is kept in Workers KV and written only on a change.

**Alerts never repeat every run:** the state is written before a message goes out. KV write failed: nothing is sent, tried again. Telegram refused: tried again. No answer: counted as sent, and logged. A refused UptimeRobot key or a failed digest start sends one Telegram message a day.

**Token rights for deploying (from the Cloudflare docs, read 2026-12-22; not tested):** Workers, product level **Admin** for the first deploy (later deploys: Editor for mall-clock), **Workers KV Storage: Edit**, one account, no zone rights; set `CLOUDFLARE_ACCOUNT_ID` so wrangler does not have to look it up.

## Before deploying

Count the account's cron triggers (Free plan: 5). This Worker uses 1.

## Deploy

1. `npx wrangler kv namespace create STATE`, then copy `wrangler.example.jsonc` to `wrangler.local.jsonc` and put the id in it.
2. `npm install && npm test && npm run typecheck && npm run deploy`

**Off until the owner says go:** the example config has `"crons": []`, so a deployed Worker with its secrets stored never runs. To turn it on, set `"crons": ["*/5 * * * *"]` in `wrangler.local.jsonc` and deploy again; `[]` turns it off. A job whose key is missing does nothing.

## Secrets (owner; type each value into the hidden prompt, never into chat or a file)

Create a fine-grained GitHub token first: GitHub > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate. Repository access: only the site's repository. Permissions: **Actions: Read and write**, nothing else.

```
npx wrangler secret put GITHUB_DISPATCH_TOKEN --config wrangler.local.jsonc
```

```
npx wrangler secret put TELEGRAM_BOT_TOKEN --config wrangler.local.jsonc
```

```
npx wrangler secret put TELEGRAM_CHAT_ID --config wrangler.local.jsonc
```

## UptimeRobot key (owner; only when the relay is wanted)

In UptimeRobot: dashboard.uptimerobot.com/integrations, section **API**, create the **read-only** API key (not the main key). Then type it into the hidden prompt:

```
npx wrangler secret put UPTIMEROBOT_API_KEY --config wrangler.local.jsonc
```

The two Telegram secrets above are also needed for the relay. To prove it once: add a monitor in UptimeRobot for an address that answers 404, wait for one "down" message, edit it to an address that answers 200, wait for one "recovered" message, then delete the monitor.
