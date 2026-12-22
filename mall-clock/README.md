# mall-clock

A Cloudflare Worker with cron triggers only. It starts `tg-daily-digest.yml` in `j172/mall`, because GitHub's own schedule runs hours late (TGDIGEST-SCHED-01, Q2096).

| Cron (UTC) | Taiwan | Mode |
|---|---|---|
| `25 0,12 * * *` | 08:25, 20:25 | instant |
| `17 11 * * *` | 19:17 | digest |

The GitHub cron stays as the fallback. A drifted GitHub run sends nothing twice: the digest keeps one marker per Taiwan day, and an instant item is sent once by id.

## Before the first deploy (SA2)
The Workers Free plan allows **5 cron triggers per account**, shared with health. This Worker takes **2**. `incident-inbox` and `muse-inbox` use 1 each; count all in use in the dashboard first (health may have more); if fewer than 2 are free, ask SA.

## Deploy (SA2)
1. `cp wrangler.example.jsonc wrangler.local.jsonc`, then `npm install` and `npx wrangler login`.
2. `npx wrangler deploy --config wrangler.local.jsonc`

## Token (the owner)
1. GitHub > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token. Repository access: **only `j172/mall`**. Permissions: **Actions: Read and write**, nothing else. Note the expiry date.
2. In this folder run the command below, and paste the token into the hidden prompt. Never paste it into a chat or a file.

```powershell
npx wrangler secret put GITHUB_DISPATCH_TOKEN --config wrangler.local.jsonc
```

## Check
The Worker's log has one line per run, for example `mall-clock: instant started (HTTP 204, 1 try)`, and the Actions page shows a `workflow_dispatch` run at that time. `HTTP 401` or `403`: the token is expired or has the wrong permission.
