// node --test read-page.test.mjs
// Never touches the live web. The browser tests read pages of a local server; they are skipped when no Playwright is found
// (name a project that has it: PAGE_READER_PLAYWRIGHT=<dir>).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_USER_AGENT, EXIT, MIN_GAP_MS, blockedBy, judge, loadChromium, parseArgs, readPage, takeLock } from './read-page.mjs';

const NOW = Date.parse('2030-01-01T00:00:00Z');
const LONG = 'A line of text that is long enough to count as a page that was really read. '.repeat(3);
const tempHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'page-reader-'));
const write = (home, name, value) => fs.writeFileSync(path.join(home, name), JSON.stringify(value));
const read = (home, name) => JSON.parse(fs.readFileSync(path.join(home, name), 'utf8'));

// a port of its own for each call, so the tests never wait for a real reader
let port = 48_100 + (process.pid % 500) * 10;
const lock = () => ({ port: (port += 1), waitMs: 0 });

function fakeChromium(answer = {}) {
  const seen = { visits: [], closed: 0, agent: null };
  const page = {
    goto: async (url) => (seen.visits.push(url), { status: () => answer.status ?? 200 }),
    waitForTimeout: async () => {},
    evaluate: async () => ({ text: LONG, hasPassword: false, hasChallenge: false, images: [], ...answer }),
    url: () => answer.address ?? seen.visits.at(-1),
    title: async () => answer.title ?? 'Title',
  };
  const context = { route: async () => {}, newPage: async () => page };
  const chromium = { launch: async () => ({ newContext: async (o) => ((seen.agent = o.userAgent), context), close: async () => { seen.closed += 1; } }) };
  return { chromium, seen };
}
const run = (args, fake, home, extra = {}) => readPage(parseArgs(args), { chromium: fake.chromium, home, lock: lock(), now: () => NOW, wait: async () => {}, ...extra });

test('arguments: one public address, honest default name, bad input is refused', () => {
  const o = parseArgs(['https://example.com/a#part', 'x+', '--images', '--max', '50']);
  assert.deepEqual([o.url, o.match.source, o.images, o.max, o.userAgent], ['https://example.com/a', 'x+', true, 50, DEFAULT_USER_AGENT]);
  assert.equal(parseArgs(['https://example.com', '--user-agent', 'my-bot/2']).userAgent, 'my-bot/2');
  for (const bad of [[], ['file:///c:/x'], ['https://u:p@example.com'], ['https://a.test', 'x', 'y'], ['https://a.test', '--max', 'z'], ['https://a.test', '('], ['https://a.test', '--nope'], ['https://a.test', '--match'], ['https://a.test', '--user-agent', ' '], ['https://a.test', '--user-agent', 'Mozilla/5.0 (Windows NT 10.0)'], ['https://a.test', '--user-agent', 'my-bot/1.0 mozilla/5.0']]) {
    assert.throws(() => parseArgs(bad), undefined, bad.join(' '));
  }
});

test('block list: a host covers its subdomains, an address covers one page, a time runs out', () => {
  const list = { 'closed.test': null, 'www.part.test': null, 'later.test': '2030-01-01T01:00:00Z', 'over.test': '2029-12-31T00:00:00Z', 'https://open.test/a?x=1': null };
  for (const a of ['https://closed.test/', 'http://CDN.closed.test/x', 'https://www.part.test/', 'https://later.test/', 'https://open.test/a?x=1#top']) assert.ok(blockedBy(list, a, NOW), a);
  for (const a of ['https://notclosed.test/', 'https://part.test/', 'https://over.test/', 'https://open.test/a?x=2', 'https://open.test/']) assert.equal(blockedBy(list, a, NOW), null, a);
  assert.throws(() => blockedBy({ 'closed.test': 'soon' }, 'https://closed.test/', NOW), /date/);
});

test('verdict: refusals, empty pages and real pages', () => {
  const page = { status: 200, title: 'T', text: LONG, hasPassword: false, hasChallenge: false };
  assert.equal(judge(page), null);
  for (const status of [401, 402, 403, 429]) assert.equal(judge({ ...page, status }).kind, 'refused', String(status));
  assert.equal(judge({ ...page, title: 'Just a moment...' }).kind, 'refused');
  assert.equal(judge({ ...page, hasChallenge: true }).kind, 'refused');
  assert.equal(judge({ ...page, hasPassword: true }).kind, 'refused');
  assert.equal(judge({ ...page, text: LONG.repeat(20), hasPassword: true, hasChallenge: true }), null, 'an article with a login box is still an article');
  assert.equal(judge({ ...page, status: 404 }).kind, 'empty');
  assert.equal(judge({ ...page, text: ' ' }).kind, 'empty');
});

test('a page is read once, with the honest name, and the visit is noted', async () => {
  const home = tempHome();
  const fake = fakeChromium({ text: `one ${LONG}\n\n two ` });
  const { code, lines } = await run(['https://example.test/a', '^two'], fake, home);
  assert.equal(code, EXIT.read);
  assert.equal(lines[1], 'two');
  assert.deepEqual([fake.seen.visits.length, fake.seen.closed, fake.seen.agent], [1, 1, DEFAULT_USER_AGENT]);
  assert.deepEqual(read(home, 'last-visits.json'), { 'example.test': NOW });
  assert.ok(!fs.existsSync(path.join(home, 'blocked.json')));
});

test('a blocked site is not asked, and no browser starts', async () => {
  const home = tempHome();
  write(home, 'blocked.json', { 'closed.test': null });
  const fake = fakeChromium();
  assert.equal((await run(['https://www.closed.test/'], fake, home)).code, EXIT.refused);
  assert.equal(fake.seen.visits.length, 0);
});

test('a page that leads to a blocked site prints none of its text', async () => {
  const home = tempHome();
  write(home, 'blocked.json', { 'closed.test': null });
  const { code, lines } = await run(['https://example.test/'], fakeChromium({ address: 'https://closed.test/x' }), home);
  assert.equal(code, EXIT.refused);
  assert.ok(!lines.join().includes('long enough'));
});

test('a refused page is remembered: the second call asks nothing', async () => {
  const home = tempHome();
  const fake = fakeChromium({ status: 403 });
  assert.equal((await run(['https://example.test/a'], fake, home)).code, EXIT.refused);
  assert.equal((await run(['https://example.test/a'], fake, home)).code, EXIT.refused);
  assert.equal(fake.seen.visits.length, 1);
  assert.deepEqual(read(home, 'blocked.json'), { 'https://example.test/a': null });
});

test('"too many requests" stops the whole site for a day and keeps the other entries', async () => {
  const home = tempHome();
  write(home, 'blocked.json', { 'closed.test': null });
  await run(['https://example.test/a'], fakeChromium({ status: 429 }), home);
  assert.deepEqual(read(home, 'blocked.json'), { 'closed.test': null, 'example.test': '2030-01-02T00:00:00.000Z' });
});

test('an empty page ends with the same code but blocks nothing', async () => {
  const home = tempHome();
  assert.equal((await run(['https://example.test/a'], fakeChromium({ text: '' }), home)).code, EXIT.refused);
  assert.ok(!fs.existsSync(path.join(home, 'blocked.json')));
});

test('two pages of one site are at least two seconds apart; another site does not wait', async () => {
  const home = tempHome();
  write(home, 'last-visits.json', { 'example.test': NOW - 500, 'old.test': NOW - 90_000_000 });
  const waits = [];
  const wait = async (ms) => void waits.push(ms);
  await run(['https://www.example.test/b'], fakeChromium(), home, { wait });
  await run(['https://other.test/'], fakeChromium(), home, { wait });
  assert.deepEqual(waits, [MIN_GAP_MS - 500]);
  assert.deepEqual(Object.keys(read(home, 'last-visits.json')).sort(), ['example.test', 'other.test'], 'visits older than a day are dropped');
});

test('one reader at a time: the second one gives up without asking, and the lock is free afterwards', async () => {
  const own = lock();
  const release = await takeLock(own);
  const fake = fakeChromium();
  assert.equal((await run(['https://example.test/'], fake, tempHome(), { lock: own })).code, EXIT.busy);
  assert.equal(fake.seen.visits.length, 0);
  await release();
  assert.equal((await run(['https://example.test/'], fake, tempHome(), { lock: own })).code, EXIT.read);
});

test('a failing browser frees the lock and still notes the visit', async () => {
  const home = tempHome();
  const own = lock();
  const broken = { chromium: { launch: async () => { throw new Error('no browser'); } } };
  await assert.rejects(run(['https://example.test/'], broken, home, { lock: own }), /no browser/);
  assert.ok(read(home, 'last-visits.json')['example.test']);
  await (await takeLock(own))();
});

test('a damaged block list stops the reader instead of opening everything', async () => {
  const home = tempHome();
  fs.writeFileSync(path.join(home, 'blocked.json'), '{ broken');
  const fake = fakeChromium();
  await assert.rejects(run(['https://example.test/'], fake, home));
  assert.equal(fake.seen.visits.length, 0);
});

let chromium = null;
try {
  chromium = loadChromium(process.env.PAGE_READER_PLAYWRIGHT ?? process.cwd());
} catch { /* the browser test is skipped */ }

test('real browser, local server: text made by script is read, blocked hosts are not reached, no cookie is printed', { skip: chromium ? false : 'no Playwright here' }, async () => {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push({ host: req.headers.host, url: req.url, agent: req.headers['user-agent'] });
    if (req.url === '/no') return void res.writeHead(403).end('no');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'secret=abc123' });
    const p = server.address().port;
    res.end(`<title>Local</title><body><img src="http://blocked.localhost:${p}/picture.png"><script>document.body.append(${JSON.stringify(`Made by script. ${LONG}`)})</script>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const home = tempHome();
  write(home, 'blocked.json', { 'blocked.localhost': null });
  const base = `http://localhost:${server.address().port}`;
  const go = (url) => readPage({ ...parseArgs([url]), settleMs: 300 }, { chromium, home, lock: lock() });
  try {
    const ok = await go(`${base}/`);
    assert.equal(ok.code, EXIT.read);
    assert.match(ok.lines.join('\n'), /status 200[\s\S]*Made by script/);
    assert.ok(!ok.lines.join('\n').includes('abc123'));
    assert.equal(asked.find((a) => a.url === '/').agent, DEFAULT_USER_AGENT);
    assert.ok(!asked.some((a) => a.url === '/picture.png'));
    assert.equal((await go(`${base}/no`)).code, EXIT.refused);
    assert.equal((await go(`${base}/no`)).code, EXIT.refused);
    assert.equal(asked.filter((a) => a.url === '/no').length, 1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
