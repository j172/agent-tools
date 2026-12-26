import { d1Db } from './db.ts';
import { identify, parseTokens, type TokenTable } from './auth.ts';
import { handleRpc } from './mcp.ts';
import { postIncident, postHeartbeat, purgeOld, type Fail } from './core.ts';

interface Env {
  DB: Parameters<typeof d1Db>[0];
  TOKENS?: string;
}

const MAX_BODY_BYTES = 16 * 1024;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let cache: { secret: string | undefined; table: TokenTable | null } | null = null;
async function tokens(env: Env): Promise<TokenTable | null> {
  if (!cache || cache.secret !== env.TOKENS) cache = { secret: env.TOKENS, table: await parseTokens(env.TOKENS) };
  return cache.table;
}

const statusFor = (f: Fail): number => (f.error === 'forbidden' || f.error === 'bad_site' ? 403 : f.error === 'too_many_open' ? 429 : f.error === 'not_found' ? 404 : 400);

export async function handle(request: Request, env: Env, now = new Date()): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === '/health' && request.method === 'GET') return new Response('ok');
  if (!['/incident', '/heartbeat', '/mcp'].includes(url.pathname)) return new Response('not found', { status: 404 });
  if (request.method !== 'POST') return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } });

  const table = await tokens(env);
  if (!table) return new Response('server not configured', { status: 500 });
  const who = await identify(request.headers.get('authorization'), table);
  if (!who) return new Response(null, { status: 401 });

  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) return new Response('payload too large', { status: 413 });
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY_BYTES) return new Response('payload too large', { status: 413 });
  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(buf)); } catch { return json({ ok: false, error: 'bad_json' }, 400); }
  if (Array.isArray(body) || typeof body !== 'object' || body === null) return json({ ok: false, error: 'bad_json', detail: 'single JSON object expected' }, 400);

  const db = d1Db(env.DB);
  if (url.pathname === '/incident') {
    const r = await postIncident(db, who, body as Record<string, unknown>, now);
    return r.ok ? json(r) : json(r, statusFor(r));
  }
  if (url.pathname === '/heartbeat') {
    const r = await postHeartbeat(db, who, body as Record<string, unknown>, now);
    return r.ok ? json(r) : json(r, statusFor(r));
  }
  const out = await handleRpc(db, who, body as Record<string, unknown>, now);
  return out === null ? new Response(null, { status: 202 }) : json(out);
}

export default {
  fetch: (request: Request, env: Env) => handle(request, env),
  async scheduled(_event: unknown, env: Env) {
    await purgeOld(d1Db(env.DB), new Date());
  },
};
