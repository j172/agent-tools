// Payload checks for the kinds `product_new`, `product_text` and `product_images` (muse -> mall). Pure, default deny, like
// stock_update. One task = { rows: [{ shop: "shopee", item_id, observed_at, ... }] }. This only keeps malformed batches out:
// the consumer re-validates every row, checks what only it can know (whose shop a link leads to, known categories, the
// daily limit) and the owner approves before anything appears.

import { OBSERVED_FUTURE_SKEW_MS } from './stockUpdate.ts';

export const PRODUCT_MAX_ROWS = 50;
/** Stays under the 64 KiB request cap in index.ts; long descriptions mean fewer rows per task. */
export const PRODUCT_MAX_BYTES = 56 * 1024;
export const PRODUCT_MAX_IMAGES = 9;

export type ProductKind = 'product_new' | 'product_text' | 'product_images';

const BASE = ['shop', 'item_id', 'observed_at'];
const FIELDS: Record<ProductKind, string[]> = {
  product_new: [...BASE, 'listed', 'short_link', 'title', 'price', 'stock', 'category', 'description', 'images', 'iopen_prod_no', 'work', 'character'],
  product_text: [...BASE, 'title', 'description', 'category'],
  product_images: [...BASE, 'images'],
};
const NEW_REQUIRED = ['listed', 'short_link', 'title', 'price', 'stock', 'category', 'description', 'images'];
const TEXT_MAX = { title: 255, description: 5000, category: 64, work: 64, character: 64 };
const ITEM_ID = /^\d{1,20}$/;
const OBSERVED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const SHORT_LINK = /^https:\/\/(s\.shopee\.tw|shp\.ee)\/[A-Za-z0-9]{1,24}$/;
/** The shop's own picture hosts (and their subdomains); a plain path, no query, no port, no user. */
const IMAGE = /^https:\/\/([a-z0-9-]+\.)*(susercontent\.com|shopeesz\.com|iopenmall\.tw)\/[A-Za-z0-9_./-]{1,200}$/;
/** The same length as the credential scan in core.ts: caught here first so the sender is told which field and why. */
const LONG_RUN = /[A-Za-z0-9_-]{32,}/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

function validateRow(kind: ProductKind, r: unknown, now: Date): string | null {
  if (!isObj(r)) return 'must be an object';
  for (const k of Object.keys(r)) if (!FIELDS[kind].includes(k)) return `unknown field: ${k}`;
  if (r.shop !== 'shopee') return 'shop must be "shopee" (the iOPEN number goes in iopen_prod_no)';
  const id = typeof r.item_id === 'string' || Number.isSafeInteger(r.item_id) ? String(r.item_id) : '';
  if (!ITEM_ID.test(id)) return 'item_id: the item number, digits';
  if (typeof r.observed_at !== 'string' || !OBSERVED_AT.test(r.observed_at) || Number.isNaN(Date.parse(r.observed_at))) return 'observed_at: ISO time with offset, e.g. 2026-01-02T10:00:00+08:00';
  if (Date.parse(r.observed_at) > now.getTime() + OBSERVED_FUTURE_SKEW_MS) return 'observed_at is in the future';
  if (kind === 'product_new') {
    const missing = NEW_REQUIRED.find((k) => r[k] === undefined || r[k] === null || r[k] === '');
    if (missing) return `missing field: ${missing}`;
  }
  if (kind === 'product_text' && r.title === undefined && r.description === undefined && r.category === undefined) return 'nothing to change (need title, description or category)';
  if (kind === 'product_images' && r.images === undefined) return 'missing field: images';
  return valueProblem(r);
}

/** Every field that is there must have the right shape, whichever kind it came with. */
function valueProblem(r: Record<string, unknown>): string | null {
  for (const [k, max] of Object.entries(TEXT_MAX)) {
    const v = r[k];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !v.trim() || v.length > max) return `${k}: 1-${max} characters`;
    if (LONG_RUN.test(v)) return `${k}: has 32 or more letters or digits in a row (a link or a code); remove it`;
  }
  if (r.listed !== undefined && typeof r.listed !== 'boolean') return 'listed: true or false';
  if (r.price !== undefined && (!isCount(r.price, 10_000_000) || r.price === 0)) return 'price: whole number > 0';
  if (r.stock !== undefined && !isCount(r.stock, 1_000_000)) return 'stock: integer 0..1000000';
  if (r.short_link !== undefined && (typeof r.short_link !== 'string' || !SHORT_LINK.test(r.short_link))) return 'short_link: the short link of the listing (https://s.shopee.tw/... or https://shp.ee/...)';
  if (r.iopen_prod_no !== undefined && (typeof r.iopen_prod_no !== 'string' || !/^P?\d{1,20}$/.test(r.iopen_prod_no))) return 'iopen_prod_no: digits, with or without a leading P';
  if (r.images === undefined) return null;
  if (!Array.isArray(r.images) || r.images.length < 1 || r.images.length > PRODUCT_MAX_IMAGES) return `images: 1 to ${PRODUCT_MAX_IMAGES}`;
  const bad = r.images.findIndex((u) => typeof u !== 'string' || !IMAGE.test(u));
  return bad < 0 ? null : `images[${bad}]: must be a picture address on the shop's own picture host, without a query`;
}

/** Error text, or null when the payload is valid for this kind. A repeated item is left to the consumer, which answers per row. */
export function validateProducts(kind: ProductKind) {
  return (p: Record<string, unknown>, now: Date): string | null => {
    const extra = Object.keys(p).filter((k) => k !== 'rows');
    if (extra.length) return `unknown field: ${extra[0]}`;
    if (!Array.isArray(p.rows) || p.rows.length < 1) return 'rows must be a non-empty array';
    if (p.rows.length > PRODUCT_MAX_ROWS) return `rows: at most ${PRODUCT_MAX_ROWS} per task`;
    for (let i = 0; i < p.rows.length; i++) {
      const why = validateRow(kind, p.rows[i], now);
      if (why) return `rows[${i}]: ${why}`;
    }
    return null;
  };
}

/** The payload as the credential scan sees it: picture addresses, already matched strictly, end in long file names. Call only after validation. */
export function productScanView(p: Record<string, unknown>): Record<string, unknown> {
  return { ...p, rows: (p.rows as Record<string, unknown>[]).map(({ images: _checked, ...rest }) => rest) };
}
