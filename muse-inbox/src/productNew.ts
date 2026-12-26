// Q2853: payload check for the `product_new` kind (mall spec SPEC-MUSE-PRODUCTS). Pure, default deny, same shape as stock_update.
// One task = { shop: "shopee", rows: [{ item_id, observed_at, link, title, price, stock, category, description, images, iopen_item_id?, work?, character? }] }.
// The inbox cannot know whose shop a short link leads to, or mall's list of works: the mall consumer re-validates everything, checks the
// shop and matches the work before it writes, and the owner approves. This check keeps incomplete or unnamed products from being stored.

import { OBSERVED_FUTURE_SKEW_MS } from './stockUpdate.ts';

export const PRODUCT_NEW_MAX_ROWS = 10;
export const PRODUCT_NEW_MAX_BYTES = 56 * 1024;
export const PRODUCT_NEW_MAX_IMAGES = 9;

const ROW_KEYS = new Set(['item_id', 'observed_at', 'link', 'title', 'price', 'stock', 'category', 'description', 'images', 'iopen_item_id', 'work', 'character']);
const ITEM_ID = /^\d{6,20}$/;
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const OBSERVED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const SHORT_LINK = /^https:\/\/(s\.shopee\.tw|shp\.ee)\/[A-Za-z0-9]{4,24}$/;
/** Shopee's own picture hosts, a bare file name, no query. */
const IMAGE = /^https:\/\/(s-cf-tw\.shopeesz\.com|cf\.shopee\.tw|down-tw\.img\.susercontent\.com)\/file\/[A-Za-z0-9_-]{16,64}$/;
/** The same length as the credential scan in core.ts: caught here first so MUSE is told which field and why. */
const LONG_RUN = /[A-Za-z0-9_-]{32,}/;
/** A series or a kind of goods is not a work: mall gives such a name no weight. Compared after plain(). */
const BROAD = new Set(['假面騎士', '超人力霸王', '鹹蛋超人', '超級戰隊', '戰隊', '特攝', '公仔', '玩具', '扭蛋', '食玩']);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && [...v].length <= max;
/** Width, case, spaces and punctuation do not matter when two names are compared. */
const plain = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Error text, or null when the payload is a valid product_new. */
export function validateProductNew(p: Record<string, unknown>, now: Date): string | null {
  const extra = Object.keys(p).filter((k) => k !== 'shop' && k !== 'rows');
  if (extra.length) return `unknown field: ${extra[0]}`;
  if (p.shop !== 'shopee') return 'shop must be "shopee" (the iOPEN number goes in iopen_item_id)';
  if (!Array.isArray(p.rows) || p.rows.length < 1) return 'rows must be a non-empty array';
  if (p.rows.length > PRODUCT_NEW_MAX_ROWS) return `rows: at most ${PRODUCT_NEW_MAX_ROWS} per task`;
  const seen = new Set<unknown>();
  for (let i = 0; i < p.rows.length; i++) {
    const why = validateRow(p.rows[i], now);
    if (why) return `rows[${i}]: ${why}`;
    const id = (p.rows[i] as Record<string, unknown>).item_id;
    if (seen.has(id)) return `rows[${i}]: item_id appears twice in this task`;
    seen.add(id);
  }
  return null;
}

function validateRow(r: unknown, now: Date): string | null {
  if (!isObj(r)) return 'must be an object';
  for (const k of Object.keys(r)) if (!ROW_KEYS.has(k)) return `unknown field: ${k}`;
  if (typeof r.item_id !== 'string' || !ITEM_ID.test(r.item_id)) return 'item_id: the Shopee item number, 6-20 digits';
  if (typeof r.link !== 'string' || !SHORT_LINK.test(r.link)) return 'link: the Shopee short link (https://s.shopee.tw/... or https://shp.ee/...)';
  if (!text(r.title, 200)) return 'title: 1-200 characters';
  if (typeof r.price !== 'number' || !Number.isFinite(r.price) || r.price <= 0 || r.price > 10_000_000) return 'price: missing or not a number > 0';
  if (typeof r.stock !== 'number' || !Number.isInteger(r.stock) || r.stock < 0 || r.stock > 1_000_000) return 'stock: integer 0..1000000';
  if (!text(r.category, 64)) return 'category: 1-64 characters';
  if (!text(r.description, 3000)) return 'description: 1-3000 characters';
  for (const k of ['title', 'category', 'description'] as const) {
    if (LONG_RUN.test(r[k] as string)) return `${k}: has 32 or more letters or digits in a row (a link or a code); remove it`;
  }
  if (!Array.isArray(r.images) || r.images.length < 1) return 'images: at least one picture is needed';
  if (r.images.length > PRODUCT_NEW_MAX_IMAGES) return `images: at most ${PRODUCT_NEW_MAX_IMAGES}`;
  const bad = r.images.findIndex((u) => typeof u !== 'string' || !IMAGE.test(u));
  if (bad >= 0) return `images[${bad}]: must be the listing's own picture on Shopee (https://s-cf-tw.shopeesz.com/file/...), without a query`;
  if (new Set(r.images).size !== r.images.length) return 'images: the same picture twice';
  if (r.iopen_item_id !== undefined && (typeof r.iopen_item_id !== 'string' || !ID.test(r.iopen_item_id))) return 'iopen_item_id: 1-64 chars of letters, digits, _ . : -';
  if (r.observed_at === undefined || typeof r.observed_at !== 'string' || !OBSERVED_AT.test(r.observed_at) || Number.isNaN(Date.parse(r.observed_at))) return 'observed_at: ISO time with offset, e.g. 2026-12-19T10:00:00+08:00';
  if (Date.parse(r.observed_at) > now.getTime() + OBSERVED_FUTURE_SKEW_MS) return 'observed_at is in the future';
  return nameProblem(r, r.title, r.description as string);
}

/** The title or a hashtag must name the work or the character (without that the product gets no page on mall). */
function nameProblem(r: Record<string, unknown>, title: string, description: string): string | null {
  const names: string[] = [];
  for (const k of ['work', 'character'] as const) {
    if (r[k] === undefined) continue;
    if (!text(r[k], 40) || [...plain(r[k] as string)].length < 2) return `${k}: 2-40 characters`;
    if (!BROAD.has(plain(r[k] as string))) names.push(plain(r[k] as string));
  }
  if (!names.length) return 'give work or character: the name of the work (for example 假面騎士Build) or of the character, not only the series or the kind of goods';
  const tags = `${title}\n${description}`.normalize('NFKC').match(/#[\p{L}\p{N}_]+/gu) ?? [];
  const places = [title, ...tags].map(plain);
  return names.some((n) => places.some((s) => s.includes(n))) ? null : 'neither the title nor a hashtag names the work or character you gave';
}

/** The payload as the credential scan sees it: checked picture addresses end in long file names and are left out. Call only after validateProductNew. */
export function productNewScanView(p: Record<string, unknown>): Record<string, unknown> {
  return { ...p, rows: (p.rows as Record<string, unknown>[]).map(({ images: _checked, ...rest }) => rest) };
}
