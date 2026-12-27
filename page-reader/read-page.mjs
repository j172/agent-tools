#!/usr/bin/env node
// Reads ONE public web page in a clean, signed-out Chrome and prints its text: for pages that build their text by script.
// A refusal (401, 402, 403, 429, captcha, login form) is final: it is remembered and never asked again. See README.md.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const EXIT = { read: 0, error: 1, refused: 3, busy: 4 };
export const DEFAULT_USER_AGENT = 'data-research-bot/1.0';
export const MIN_GAP_MS = 2000;
const LOCK_PORT = 47913;
const MIN_TEXT = 80;
const DAY_MS = 86_400_000;
const REFUSED_STATUS = new Set([401, 402, 403, 407, 429, 451]);
const CHALLENGE = /captcha|just a moment|attention required|verify (that )?you are (a )?human|are you a robot|access denied/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const siteOf = (url) => new URL(url).host.toLowerCase().replace(/^www\./, '');

const USAGE = `usage: read-page <address> [options]
  --match <regex>       print only the lines that match
  --images              also list pictures wider than 200 px
  --max <n>             print at most n characters (default 8000)
  --user-agent <name>   default ${DEFAULT_USER_AGENT}
  --locale <tag>        browser language (default ja-JP)
  --playwright <dir>    project whose Playwright is used (default: the current folder)
exit codes: 0 read, 1 error, 3 refused or empty, 4 another reader is still running`;

export function parseArgs(argv) {
  const o = { url: null, match: null, images: false, max: 8000, userAgent: DEFAULT_USER_AGENT, locale: 'ja-JP', playwright: process.cwd() };
  const names = { '--match': 'match', '--max': 'max', '--user-agent': 'userAgent', '--locale': 'locale', '--playwright': 'playwright' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--images') o.images = true;
    else if (names[a]) {
      const value = argv[(i += 1)];
      if (value === undefined) throw new Error(`${a} needs a value`);
      o[names[a]] = value;
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (o.url === null) o.url = a;
    else if (o.match === null) o.match = a;
    else throw new Error(`one page at a time; not understood: ${a}`);
  }
  let url;
  try {
    url = new URL(o.url ?? '');
  } catch {
    throw new Error('an address starting with http:// or https:// is needed');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('only http and https pages');
  if (url.username || url.password) throw new Error('public pages only: no user name or password in the address');
  url.hash = '';
  o.url = url.href;
  o.max = Number(o.max);
  if (!Number.isInteger(o.max) || o.max < 1) throw new Error('--max needs a whole number');
  if (!o.userAgent.trim()) throw new Error('--user-agent must not be empty');
  refuseBrowserName(o.userAgent);
  o.match = o.match === null ? null : new RegExp(o.match);
  return o;
}

// ---- files in the home folder of the tool, never in the repository ----
export const homeDir = () => process.env.PAGE_READER_HOME || path.join(os.homedir(), '.page-reader');

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${file} must hold one JSON object`);
  return value;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(part, file);
}

/**
 * The entry that forbids this address, or null. Keys are a host (it and its subdomains) or a full address (that page only);
 * the value is null (for good) or the time from which the site may be asked again.
 */
export function blockedBy(list, address, now) {
  const url = new URL(address);
  url.hash = '';
  const host = url.hostname.toLowerCase();
  for (const [key, until] of Object.entries(list)) {
    if (until !== null) {
      const end = Date.parse(until);
      if (Number.isNaN(end)) throw new Error(`block list: "${key}" needs null or a date and time`);
      if (end <= now) continue;
    }
    const k = key.toLowerCase();
    if (key.includes('://') ? key === url.href : host === k || host.endsWith(`.${k}`)) return { key, until };
  }
  return null;
}

/** One browser on the whole computer: a local port is the lock, so the system frees it even when a reader is killed. */
export async function takeLock({ port = LOCK_PORT, waitMs = 120_000, stepMs = 500 } = {}) {
  const end = Date.now() + waitMs;
  for (;;) {
    const server = net.createServer((socket) => socket.destroy());
    const taken = await new Promise((resolve, reject) => {
      server.once('error', (e) => (e.code === 'EADDRINUSE' || e.code === 'EACCES' ? resolve(false) : reject(e)));
      server.listen({ port, host: '127.0.0.1', exclusive: true }, () => resolve(true));
    });
    if (taken) return () => new Promise((resolve) => server.close(() => resolve()));
    if (Date.now() >= end) return null;
    await sleep(stepMs);
  }
}

export function loadChromium(dir) {
  const require = createRequire(path.join(path.resolve(dir), 'package.json'));
  for (const name of ['playwright', 'playwright-core', '@playwright/test']) {
    try {
      return require(name).chromium;
    } catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e;
    }
  }
  throw new Error(`no Playwright in ${path.resolve(dir)}: run this from a project that has it, or name one with --playwright`);
}

/** Why the page counts as refused or empty, or null when it was read. */
export function judge({ status, title, text, hasPassword, hasChallenge }) {
  const short = text.trim().length < 1500;
  if (REFUSED_STATUS.has(status)) return { kind: 'refused', why: `status ${status}` };
  if (short && (hasChallenge || CHALLENGE.test(title) || CHALLENGE.test(text))) return { kind: 'refused', why: 'captcha or access check' };
  if (short && hasPassword) return { kind: 'refused', why: 'login form' };
  if (status >= 400) return { kind: 'empty', why: `status ${status}` };
  if (text.trim().length < MIN_TEXT) return { kind: 'empty', why: 'no text' };
  return null;
}

/** The reader never passes itself off as a person's browser. */
function refuseBrowserName(userAgent) {
  if (/mozilla\//i.test(userAgent)) throw new Error('--user-agent must say honestly that you are a bot; a "Mozilla/" browser name is refused');
}

async function visit(chromium, o, isBlocked) {
  refuseBrowserName(o.userAgent); // also for callers that do not go through parseArgs
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ userAgent: o.userAgent, locale: o.locale, viewport: { width: 1200, height: 1400 }, acceptDownloads: false });
    // a page must not reach a blocked site through its own pictures, scripts or frames either
    await context.route((url) => /^https?:$/.test(url.protocol) && isBlocked(url.href), (route) => route.abort());
    const page = await context.newPage();
    const response = await page.goto(o.url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForTimeout(o.settleMs ?? 4000);
    await page.evaluate(async () => {
      for (let y = 0; y < Math.min(document.body?.scrollHeight ?? 0, 12_000); y += 900) {
        scrollTo(0, y);
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    });
    const seen = await page.evaluate(() => ({
      text: document.body?.innerText ?? '',
      hasPassword: [...document.querySelectorAll('input[type=password]')].some((e) => e.getClientRects().length > 0),
      hasChallenge: [...document.querySelectorAll('iframe')].some((f) => /recaptcha\/api2\/bframe|hcaptcha\.com|challenges\.cloudflare\.com/.test(f.src)),
      images: [...document.images].filter((i) => i.naturalWidth > 200).map((i) => ({ width: i.naturalWidth, height: i.naturalHeight, src: i.currentSrc || i.src, alt: i.alt })),
    }));
    return { status: response?.status() ?? 0, address: page.url(), title: await page.title(), ...seen };
  } finally {
    await Promise.race([browser.close().catch(() => {}), sleep(4000)]);
  }
}

/** Reads one page. Returns { code, lines }; the page is asked for at most once. */
export async function readPage(o, { chromium, home = homeDir(), lock = {}, now = Date.now, wait = sleep } = {}) {
  const blockFile = path.join(home, 'blocked.json');
  const visitFile = path.join(home, 'last-visits.json');
  const isBlocked = (address) => blockedBy(readJson(blockFile), address, now());
  const blockedAnswer = (b) => ({ code: EXIT.refused, lines: [`BLOCKED: ${b.key} is on the block list${b.until ? ` until ${b.until}` : ''}; the page was not asked`] });

  const before = isBlocked(o.url);
  if (before) return blockedAnswer(before);
  const release = await takeLock(lock);
  if (!release) return { code: EXIT.busy, lines: ['BUSY: another reader is still running; the page was not asked'] };
  try {
    const now2 = isBlocked(o.url); // the reader before us may have been refused
    if (now2) return blockedAnswer(now2);
    const browserType = chromium ?? loadChromium(o.playwright);
    const site = siteOf(o.url);
    const since = now() - (Number(readJson(visitFile)[site]) || 0);
    if (since >= 0 && since < MIN_GAP_MS) await wait(MIN_GAP_MS - since);

    let page;
    try {
      page = await visit(browserType, o, isBlocked);
    } finally {
      const visits = Object.fromEntries(Object.entries(readJson(visitFile)).filter(([, at]) => now() - Number(at) < DAY_MS));
      writeJson(visitFile, { ...visits, [site]: now() });
    }

    const landed = /^https?:/.test(page.address) ? isBlocked(page.address) : null;
    if (landed) return { code: EXIT.refused, lines: [`BLOCKED: the page led to ${landed.key}, which is on the block list`] };
    const head = `status ${page.status} | ${page.address} | ${page.title} | ${page.text.length} characters`;
    const verdict = judge(page);
    if (verdict) {
      if (verdict.kind === 'refused') {
        const list = readJson(blockFile);
        if (page.status === 429) list[new URL(o.url).hostname.toLowerCase()] = new Date(now() + DAY_MS).toISOString();
        else list[o.url] = null;
        writeJson(blockFile, list);
      }
      return { code: EXIT.refused, lines: [head, `${verdict.kind === 'refused' ? 'REFUSED' : 'EMPTY'} (${verdict.why}): stop here, do not try another way`] };
    }
    const text = page.text.split('\n').map((l) => l.trim()).filter((l) => l && (!o.match || o.match.test(l))).join('\n');
    const lines = [head, text.slice(0, o.max)];
    if (text.length > o.max) lines.push(`CUT: ${text.length - o.max} more characters; use --max or --match`);
    if (o.images) lines.push(...page.images.map((i) => `IMG ${i.width}x${i.height} ${i.src} | ${i.alt}`.slice(0, 260)));
    return { code: EXIT.read, lines };
  } finally {
    await release();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes('--help')) {
    console.log(USAGE);
    return argv.length ? EXIT.read : EXIT.error;
  }
  try {
    const { code, lines } = await readPage(parseArgs(argv));
    console.log(lines.join('\n'));
    return code;
  } catch (e) {
    console.error(`ERROR: ${String(e?.message ?? e).split('\n')[0]}`);
    return EXIT.error;
  }
}

const started = process.argv[1] && fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : null;
if (started === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const code = await main();
  process.stdout.write('', () => process.exit(code)); // a browser that hangs while closing must not keep us alive
}
