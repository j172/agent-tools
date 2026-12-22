# mall-clock

A Cloudflare Worker with one cron trigger (`*/5 * * * *`). It runs outside our web host, so it still works when the host is down.

| Job | When | What |
|---|---|---|
| Uptime | every 5 minutes | GET the three home pages (UA `data-research-bot/1.0`, 10 s). Two failures in a row send one Telegram alert; the first 200 afterwards sends one recovery line. |
| Digest | 00:25 and 12:25 UTC (instant), 11:20 UTC (daily) | `workflow_dispatch` of `tg-daily-digest.yml` in j172/mall. The workflow's own GitHub cron stays as the fallback; the script's sent marker stops a double send. |

**The uptime check is off by default.** It runs only when the variable `UPTIME_ENABLED` is `on`; leave it unset to run the digest alone.

State is kept in Workers KV and written only when a site changes state.

## Before deploying

Count the account's cron triggers (Free plan: 5). This Worker uses 1.

## Deploy (SA2)

1. `npx wrangler kv namespace create STATE`, then copy `wrangler.example.jsonc` to `wrangler.local.jsonc` and put the id in it.
2. `npm install && npm test && npm run typecheck && npm run deploy`

## Secrets (owner; type each value into the hidden prompt, never into chat or a file)

Create a fine-grained GitHub token first: GitHub > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate. Repository access: only `j172/mall`. Permissions: **Actions: Read and write**, nothing else.

```
npx wrangler secret put GITHUB_DISPATCH_TOKEN --config wrangler.local.jsonc
```

```
npx wrangler secret put TELEGRAM_BOT_TOKEN --config wrangler.local.jsonc
```

```
npx wrangler secret put TELEGRAM_CHAT_ID --config wrangler.local.jsonc
```

## Prove the alert once

With `UPTIME_ENABLED` on, deploy once with `--var UPTIME_TEST_URL:https://mall.j172.tw/__uptime-test-dead` (a 404). Within 10 minutes there is one alert. Then deploy with `--var UPTIME_TEST_URL:https://mall.j172.tw/`: one recovery line. Then deploy without `--var`. While the variable is set, the real sites are not checked.
