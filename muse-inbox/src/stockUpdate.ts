// MSS-01: payload check for the `stock_update` kind (mall spec docs/SPEC-MUSE-STOCK-SYNC.md §3). Pure, default deny: an unknown key or a bad value rejects the whole task.
// One task = { shop: "shopee" | "iopen", rows: [{ item_id, model_id?, shopee_item_id?, stock?, price?, title?, listed?, observed_at }] }, up to 50 rows.
// The mall consumer re-validates everything; this check only keeps obviously bad batches from being stored.

export const STOCK_UPDATE_MAX_ROWS = 50;
/** Room for 50 maximal rows (200-character Chinese titles, all ids at 64 characters, about 1 KB each); stays under the 64 KiB request cap in index.ts. */
export const STOCK_UPDATE_MAX_BYTES = 56 * 1024;
/** observed_at may be at most this far ahead of the server clock (clock skew between the two sides). */
export const OBSERVED_FUTURE_SKEW_MS = 5 * 60 * 1000;

const ROW_KEYS = new Set(['item_id', 'model_id', 'shopee_item_id', 'stock', 'price', 'title', 'listed', 'observed_at']);
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const OBSERVED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Error text, or null when the payload is a valid stock_update. */
export function validateStockUpdate(p: Record<string, unknown>, now: Date): string | null {
  const extra = Object.keys(p).filter((k) => k !== 'shop' && k !== 'rows');
  if (extra.length) return `unknown field: ${extra[0]}`;
  if (p.shop !== 'shopee' && p.shop !== 'iopen') return 'shop must be "shopee" or "iopen"';
  if (!Array.isArray(p.rows) || p.rows.length < 1) return 'rows must be a non-empty array';
  if (p.rows.length > STOCK_UPDATE_MAX_ROWS) return `rows: at most ${STOCK_UPDATE_MAX_ROWS} per task`;
  for (let i = 0; i < p.rows.length; i++) {
    const why = validateRow(p.rows[i], p.shop, now);
    if (why) return `rows[${i}]: ${why}`;
  }
  return null;
}

function validateRow(r: unknown, shop: string, now: Date): string | null {
  if (!isObj(r)) return 'must be an object';
  for (const k of Object.keys(r)) if (!ROW_KEYS.has(k)) return `unknown field: ${k}`;
  if (typeof r.item_id !== 'string' || !ID.test(r.item_id)) return 'item_id: 1-64 chars of letters, digits, _ . : -';
  for (const k of ['model_id', 'shopee_item_id'] as const) {
    if (r[k] !== undefined && (typeof r[k] !== 'string' || !ID.test(r[k] as string))) return `${k}: 1-64 chars of letters, digits, _ . : -`;
  }
  if (r.shopee_item_id !== undefined && shop !== 'iopen') return 'shopee_item_id is only for shop "iopen" rows';
  if (r.stock !== undefined && (typeof r.stock !== 'number' || !Number.isInteger(r.stock) || r.stock < 0 || r.stock > 1_000_000)) return 'stock: integer 0..1000000';
  if (r.price !== undefined && (typeof r.price !== 'number' || !Number.isFinite(r.price) || r.price <= 0 || r.price > 10_000_000)) return 'price: number > 0';
  if (r.title !== undefined && (typeof r.title !== 'string' || !r.title.trim() || [...r.title].length > 200)) return 'title: 1-200 characters';
  if (r.listed !== undefined && typeof r.listed !== 'boolean') return 'listed: true or false';
  if (r.stock === undefined && r.price === undefined && r.title === undefined && r.listed === undefined) return 'nothing to change (need stock, price, title or listed)';
  if (typeof r.observed_at !== 'string' || !OBSERVED_AT.test(r.observed_at) || Number.isNaN(Date.parse(r.observed_at))) return 'observed_at: ISO time with offset, e.g. 2026-12-19T10:00:00+08:00';
  if (Date.parse(r.observed_at) > now.getTime() + OBSERVED_FUTURE_SKEW_MS) return 'observed_at is in the future';
  return null;
}
