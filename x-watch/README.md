# x-watch

A small Cloudflare Worker that asks the xAI API for new public posts of a fixed list of X accounts and serves the result as JSON. It needs no PC. Anything that can read a web address can use the result, so no reader has to hold the API key.

| Address | What |
|---|---|
| `/latest.json` | the last round |
| `/runs.json` | the last 28 rounds, kept 14 days |

Both only read what is stored: no request from outside can start a paid search.

## What a round does

One request per group (1 to 20 accounts) with the `x_search` tool, limited to these accounts and to the days since the group's last good round (at most 72 hours). A post counts only if its account is in the group, its number is real and the time inside the number lies in the window. Everything else is counted as `dropped`. Treat every result as a lead and open the post before you use it.

## Limits

`POSTS_PER_DAY` and `USD_PER_DAY` (cost as the API reports it), and a stop for the rest of the UTC day after two failures in a row. The limits are checked before each request, so one request can go over them. The API may also charge a prepaid balance: set a spending limit in the xAI console as well.

## Set up

1. `npm install && npm test && npm run typecheck`
2. `npx wrangler kv namespace create STATE`, copy `wrangler.example.jsonc` to `wrangler.local.jsonc`, fill in the id and your accounts
3. `npm run deploy` (`"crons": []` = off)
4. Key: `npx wrangler secret put XAI_API_KEY --config wrangler.local.jsonc`, or from a settings file without showing it: `node scripts/put-secret.ts <file>`
5. Set the times (UTC) in `crons` and deploy again. The Free plan allows 5 cron triggers per account.
