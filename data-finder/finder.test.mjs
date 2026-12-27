import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildRecords, checkLinks, ensureIndex, freshness, refresh, search } from "./finder.mjs";

const HEADER =
  '"資料集識別碼","資料集名稱","提供機關","授權方式","詮釋資料更新時間","更新頻率","檔案格式","資料下載網址","主要欄位說明","資料集描述","提供機關聯絡人姓名","提供機關聯絡人電話"';
const row = (id, title, description = "") =>
  `"${id}","${title}","臺北市政府社會局","第1版","2026-10-13 21:02:27","不定期更新","CSV;CSV","https://example.gov.tw/${id}.csv","編號;路線","${description}","王小明","02-2720-8889"`;
const CSV = "\ufeff" + [HEADER, row("1", "臺北市敬老愛心卡路線表", "洽 02-27208889 分機 1234 或 a@b.gov.tw"), row("2", "公園清冊", 'he said ""hi"",\nsecond line')].join("\r\n");

test("contact columns, phone numbers and e-mail addresses never reach the records", () => {
  const all = JSON.stringify(buildRecords(CSV));
  for (const secret of ["王小明", "2720", "a@b.gov.tw"]) assert.ok(!all.includes(secret), secret);
});

test("quoted fields keep quotes, commas and line breaks", () => {
  assert.equal(buildRecords(CSV)[1].description, 'he said "hi",\nsecond line');
});

test("synonyms and 臺/台 match; all words are required; partial matches are marked", () => {
  const records = buildRecords(CSV);
  const synonyms = [["敬老卡", "敬老愛心卡"]];
  assert.deepEqual(search(records, "敬老卡 台北市", synonyms).results.map((r) => r.id), ["1"]);
  assert.equal(search(records, "敬老卡 台北市", synonyms).partial, false);
  assert.equal(search(records, "敬老卡 火星", synonyms).partial, true);
  assert.deepEqual(search(records, "火星", synonyms), { partial: false, results: [] });
});

test("freshness follows the stated frequency and says unknown when there is none", () => {
  const now = new Date("2026-12-23T00:00:00Z");
  const at = (frequency, updated) => freshness({ frequency, updated }, now);
  assert.equal(at("每1年", "2026-12-20 10:00:00"), "ok");
  assert.equal(at("每1日", "2026-10-01 10:00:00"), "late");
  assert.equal(at("每3個月", "2026-10-01 10:00:00"), "ok");
  assert.equal(at("不定期更新", "2026-12-20 10:00:00"), "unknown");
  assert.equal(at("每1日", ""), "unknown");
});

test("link check sends one request per dataset with a 2 s gap", async () => {
  const calls = [];
  const gaps = [];
  const out = await checkLinks(buildRecords(CSV), {
    fetchImpl: async (url) => (calls.push(url), { status: 200 }),
    sleep: async (ms) => gaps.push(ms),
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(gaps, [2000]);
  assert.equal(out[0].status, "HTTP 200");
});

test("a failed or short download keeps the old index", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "finder-"));
  process.env.DATA_FINDER_DIR = dir;
  try {
    const index = path.join(dir, "index.jsonl");
    writeFileSync(index, "old\n");
    await assert.rejects(refresh({ fetchImpl: async () => ({ ok: false, status: 503 }) }), /503/);
    await assert.rejects(refresh({ fetchImpl: async () => ({ ok: true, text: async () => CSV }) }), /only 2 datasets/);
    assert.equal(readFileSync(index, "utf8"), "old\n");
    assert.equal(await refresh({ fetchImpl: async () => ({ ok: true, text: async () => CSV }), minDatasets: 1 }), 2);
  } finally {
    delete process.env.DATA_FINDER_DIR;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("after a failed weekly refresh the old copy is used and there is no retry for a day", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "finder-"));
  process.env.DATA_FINDER_DIR = dir;
  try {
    writeFileSync(path.join(dir, "index.jsonl"), "old\n");
    const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000);
    utimesSync(path.join(dir, "index.jsonl"), eightDaysAgo, eightDaysAgo);
    let calls = 0;
    const refreshImpl = async () => {
      calls++;
      throw new Error("HTTP 524");
    };
    const log = [];
    const run = (now) => ensureIndex({ now, refreshImpl, log: (m) => log.push(m) });
    await run(Date.now());
    await run(Date.now() + 3_600_000);
    assert.equal(calls, 1);
    assert.match(log[0], /524.*using the copy of/);
    await run(Date.now() + 2 * 86_400_000);
    assert.equal(calls, 2);
  } finally {
    delete process.env.DATA_FINDER_DIR;
    rmSync(dir, { recursive: true, force: true });
  }
});
