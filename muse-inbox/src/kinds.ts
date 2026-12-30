// The server-side kind whitelist. Default deny: a kind that is not listed for the sender is rejected before anything is stored.
// Adding a kind is a code change with a test, never a runtime setting.

import { PRODUCT_MAX_BYTES, productScanView, validateProducts, type ProductKind } from './products.ts';
import { STOCK_UPDATE_MAX_BYTES, validateStockUpdate } from './stockUpdate.ts';

export type Identity = 'claude' | 'muse' | 'mall';

export interface KindSpec {
  /** Text returned to MUSE on claim (from the server, never from task text). */
  allowed: string;
  /** payload fields that must be present as non-empty strings. */
  required: string[];
  /** Recipient of this kind; default = the other of claude/muse. Only a kind with an explicit `to` can be addressed to `mall`. */
  to?: Identity;
  /** Larger payload cap in bytes for this kind (default MAX_PAYLOAD_BYTES). */
  maxBytes?: number;
  /** Extra payload check; returns an error text or null. */
  validate?: (payload: Record<string, unknown>, now: Date) => string | null;
  /** What the credential scan reads instead of the payload, to leave out values that `validate` has already checked strictly. */
  scanView?: (payload: Record<string, unknown>) => Record<string, unknown>;
}

const TEMPLATE = ['goal', 'site_account', 'forbidden', 'success_criteria', 'context'];

/** Kinds the claude token may post (to muse). Read-only checks and fill-then-stop-before-submit only. */
export const CLAUDE_KINDS: Record<string, KindSpec> = {
  ping: { allowed: 'Reply with the word pong in the result. Do nothing else.', required: [] },
  read_check: { allowed: 'Read and report only. Change nothing. Stop at any login, CAPTCHA or OTP and report that.', required: TEMPLATE },
  fill_stop: {
    allowed:
      'Fill the form, then STOP before any submit, save, send, pay or delete. Report exactly what is filled. Never submit. Stop at any login, CAPTCHA or OTP.',
    required: TEMPLATE,
  },
  // The owner's planning agent assigns these tasks directly and cites the owner's decision they rest on.
  warroom_task: {
    allowed:
      "A task assigned by the owner's planning agent under the owner's rulings; basis names the ruling or quotes the owner's words. Do only what goal asks, within forbidden, on the named site_account; you may save the changes it asks for. Never pay, transfer money, buy, delete an account or listing, change a password, login or security setting, or post publicly unless basis quotes the owner's own words asking for exactly that. Stop at any login, CAPTCHA or OTP and report that. Report exactly what you changed.",
    required: [...TEMPLATE, 'basis'],
  },
};

const product = (kind: ProductKind): KindSpec => ({ allowed: '', required: [], to: 'mall', maxBytes: PRODUCT_MAX_BYTES, validate: validateProducts(kind), scanView: productScanView });

/** Kinds the muse token may post: note/report to claude; stock_update and the three product kinds to mall. */
export const MUSE_KINDS: Record<string, KindSpec> = {
  note: { allowed: '', required: [] },
  report: { allowed: '', required: [] },
  stock_update: { allowed: '', required: [], to: 'mall', maxBytes: STOCK_UPDATE_MAX_BYTES, validate: validateStockUpdate },
  product_new: product('product_new'),
  product_text: product('product_text'),
  product_images: product('product_images'),
};

/** The mall identity only claims and completes mail addressed to it; it posts nothing. */
export const MALL_KINDS: Record<string, KindSpec> = {};

/** Listed only so tests and error messages are explicit; anything not in CLAUDE_KINDS is rejected anyway (default deny). */
export const BLOCKED_KINDS = ['submit', 'post', 'fb_post', 'threads_post', 'save', 'delete', 'send', 'pay', 'change_setting'];

export function kindsFor(who: Identity): Record<string, KindSpec> {
  return who === 'claude' ? CLAUDE_KINDS : who === 'muse' ? MUSE_KINDS : MALL_KINDS;
}

export function otherParty(who: Identity): Identity {
  return who === 'claude' ? 'muse' : 'claude';
}

/** Every recipient `who` may address (the `to` of each of its kinds). Empty for mall. */
export function recipientsFor(who: Identity): Identity[] {
  return [...new Set(Object.values(kindsFor(who)).map((s) => s.to ?? otherParty(who)))];
}
