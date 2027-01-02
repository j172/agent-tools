// Stateless MCP over HTTP (JSON-RPC 2.0) for the claiming sessions (mallsa, hsa) and the read-only routine.
import type { Db } from './db.ts';
import type { Identity } from './auth.ts';
import { claimIncident, listIncidents, resolveIncident } from './core.ts';

const PROTOCOL = '2025-03-26';

const TOOLS = [
  { name: 'list_incidents', description: 'List incidents (your site; the routine sees both). Urgent first. Watcher finds are left out unless `which` asks: finds, or unclaimed_finds (open, no lane after 3 hours counted 06:00-24:00 Taipei).', inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'claimed', 'resolved'] }, limit: { type: 'integer' }, which: { type: 'string', enum: ['finds', 'unclaimed_finds'] } } } },
  { name: 'claim_incident', description: 'Claim an open incident of your site. For a watcher find, `lane` names who takes it.', inputSchema: { type: 'object', properties: { id: { type: 'integer' }, lane: { type: 'string' } }, required: ['id'] } },
  { name: 'resolve_incident', description: 'Resolve an incident of your site with a short note. A second call is a no-op.', inputSchema: { type: 'object', properties: { id: { type: 'integer' }, resolution: { type: 'string' } }, required: ['id'] } },
];

interface Rpc { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> }
const ok = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result });
const err = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const text = (value: unknown, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], ...(isError ? { isError: true } : {}) });

/** JSON-RPC response, or null for a notification (the caller answers 202). */
export async function handleRpc(db: Db, who: Identity, rpc: Rpc, now: Date): Promise<unknown | null> {
  if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return err(rpc.id, -32600, 'invalid request');
  if (rpc.id === undefined) return null;
  switch (rpc.method) {
    case 'initialize':
      return ok(rpc.id, { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'incident-inbox', version: '0.1.0' } });
    case 'ping':
      return ok(rpc.id, {});
    case 'tools/list':
      return ok(rpc.id, { tools: TOOLS });
    case 'tools/call': {
      const name = rpc.params?.name;
      const a = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
      let r;
      if (name === 'list_incidents') r = await listIncidents(db, who, a.status, a.limit, a.which, now);
      else if (name === 'claim_incident') r = await claimIncident(db, who, a.id, now, a.lane);
      else if (name === 'resolve_incident') r = await resolveIncident(db, who, a.id, a.resolution, now);
      else return err(rpc.id, -32602, 'unknown tool');
      return ok(rpc.id, text(r, !r.ok));
    }
    default:
      return err(rpc.id, -32601, 'method not found');
  }
}
