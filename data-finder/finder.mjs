#!/usr/bin/env node
// Search the data.gov.tw dataset catalogue in normal words. No dependencies. The catalogue and the index stay outside the repository.
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CATALOG_URL = "https://data.gov.tw/datasets/export/csv";
export const USER_AGENT = "data-research-bot/1.0";
export const REFRESH_AFTER_MS = 7 * 86_400_000;
export const RETRY_AFTER_MS = 86_400_000;
export const CHECK_GAP_MS = 2000;
const MIN_DATASETS = 10_000;

/** Only these columns are kept, so the contact name and phone columns never reach the index. */
const COLUMNS = {
  id: "資料集識別碼",
  title: "資料集名稱",
  agency: "提供機關",
  licence: "授權方式",
  updated: "詮釋資料更新時間",
  frequency: "更新頻率",
  format: "檔案格式",
  download: "資料下載網址",
  fields: "主要欄位說明",
  description: "資料集描述",
};

export function* parseCsv(text) {
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      field = "";
      yield row;
      row = [];
    } else if (c !== "\r") field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    yield row;
  }
}

/** Phone numbers and e-mail addresses that publishers typed into free text. */
export const dropContacts = (text) =>
  text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "")
    .replace(/(\(0\d{1,3}\)|\b0\d{1,3}-)\s?\d{3,4}-?\d{3,4}(\s?(#|分機)\s?\d+)?/g, "")
    .replace(/\b09\d{2}-?\d{3}-?\d{3}\b/g, "");

export function buildRecords(csvText) {
  const rows = parseCsv(csvText);
  const header = rows.next().value ?? [];
  const at = Object.entries(COLUMNS).map(([key, name]) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`the catalogue has no column "${name}"`);
    return [key, i];
  });
  const records = [];
  for (const row of rows) {
    const record = Object.fromEntries(at.map(([key, i]) => [key, (row[i] ?? "").trim()]));
    if (!record.id) continue;
    record.description = dropContacts(record.description);
    record.fields = dropContacts(record.fields);
    records.push(record);
  }
  return records;
}

const indexDir = () => process.env.DATA_FINDER_DIR || path.join(homedir(), ".cache", "data-finder");
const indexFile = () => path.join(indexDir(), "index.jsonl");

/** Builds the index from a catalogue file, or from one download of the official export. The old index stays if anything fails. */
export async function refresh({ from, fetchImpl = fetch, minDatasets = MIN_DATASETS } = {}) {
  let text;
  if (from) text = readFileSync(from, "utf8");
  else {
    const res = await fetchImpl(CATALOG_URL, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`catalogue download: HTTP ${res.status}`);
    text = await res.text();
  }
  const records = buildRecords(text);
  if (records.length < minDatasets) throw new Error(`only ${records.length} datasets read; expected at least ${minDatasets}`);
  mkdirSync(indexDir(), { recursive: true });
  const temp = `${indexFile()}.${process.pid}.tmp`;
  writeFileSync(temp, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  renameSync(temp, indexFile());
  return records.length;
}

async function loadIndex() {
  const records = [];
  for await (const line of createInterface({ input: createReadStream(indexFile(), "utf8"), crlfDelay: Infinity })) {
    if (line) records.push(JSON.parse(line));
  }
  return records;
}

const normalise = (s) => s.toLowerCase().replaceAll("臺", "台");

export const loadSynonyms = () =>
  JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "synonyms.json"), "utf8"));

const WEIGHTS = [
  ["title", 10],
  ["agency", 4],
  ["fields", 2],
  ["description", 1],
];

/** Every word (or one of its synonyms) must appear; if nothing has all of them, the closest partial matches are returned and marked. */
export function search(records, query, synonyms = loadSynonyms()) {
  const words = normalise(query).split(/\s+/).filter(Boolean);
  const variants = words.map((w) => {
    const group = synonyms.find((g) => g.map(normalise).includes(w));
    return group ? group.map(normalise) : [w];
  });
  if (!words.length) return { partial: false, results: [] };
  const scored = [];
  for (const record of records) {
    const texts = WEIGHTS.map(([key, weight]) => [normalise(record[key]), weight]);
    let score = 0;
    let matched = 0;
    for (const forms of variants) {
      const best = Math.max(0, ...texts.map(([t, weight]) => (forms.some((f) => t.includes(f)) ? weight : 0)));
      score += best;
      if (best) matched++;
    }
    if (matched) scored.push({ record, matched, score });
  }
  const full = scored.filter((s) => s.matched === words.length);
  const pool = full.length ? full : scored;
  pool.sort((a, b) => b.matched - a.matched || b.score - a.score || b.record.updated.localeCompare(a.record.updated));
  return { partial: !full.length && pool.length > 0, results: pool.map((s) => s.record) };
}

const PERIOD_DAYS = { 分: 1 / 1440, 時: 1 / 24, 日: 1, 天: 1, 週: 7, 周: 7, 月: 31, 季: 92, 年: 366 };

/**
 * Freshness of the catalogue entry against the publisher's own stated frequency. It is read from the metadata update time, which is
 * not proof that the data file itself changed.
 */
export function freshness(record, now = new Date()) {
  const m = /^每(\d*)\s*(?:個)?(分|小?時|日|天|週|周|月|季|年)/.exec(record.frequency);
  const updated = Date.parse(record.updated.replace(" ", "T") + "+08:00");
  if (!m || Number.isNaN(updated)) return "unknown";
  const days = Number(m[1] || 1) * PERIOD_DAYS[m[2].at(-1)];
  return now.getTime() - updated > Math.max(7, days * 2) * 86_400_000 ? "late" : "ok";
}

export const datasetUrl = (id) => `https://data.gov.tw/dataset/${encodeURIComponent(id)}`;

/** One request for the first download link of each dataset, at least 2 s apart. Only run when asked. */
export async function checkLinks(records, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const out = [];
  let requested = false;
  for (const record of records) {
    const url = record.download.split(";")[0].trim();
    if (!/^https?:\/\//i.test(url)) {
      out.push({ id: record.id, status: "no download link" });
      continue;
    }
    if (requested) await sleep(CHECK_GAP_MS);
    requested = true;
    try {
      const res = await fetchImpl(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) });
      await res.body?.cancel();
      out.push({ id: record.id, status: `HTTP ${res.status}`, url });
    } catch (error) {
      out.push({ id: record.id, status: `failed: ${error.cause?.code ?? error.name}`, url });
    }
  }
  return out;
}

export function format(record, now) {
  return [
    `${record.id}  ${record.title}`,
    `  agency: ${record.agency} | licence: ${record.licence}`,
    `  metadata updated: ${record.updated || "unknown"} | frequency: ${record.frequency || "not stated"} | freshness: ${freshness(record, now)}`,
    `  format: ${[...new Set(record.format.split(";"))].join(", ")} | ${datasetUrl(record.id)}`,
  ].join("\n");
}

const fileAge = (file, now) => (existsSync(file) ? now - statSync(file).mtimeMs : Infinity);

/** Refreshes a week-old index. After a failure the old copy is used and the download is not retried for a day. */
export async function ensureIndex({ now = Date.now(), refreshImpl = refresh, log = console.error } = {}) {
  const age = fileAge(indexFile(), now);
  if (age <= REFRESH_AFTER_MS) return;
  const failed = path.join(indexDir(), "refresh-failed");
  const old = () => `using the copy of ${statSync(indexFile()).mtime.toISOString().slice(0, 10)}`;
  if (age !== Infinity && fileAge(failed, now) <= RETRY_AFTER_MS) return log(`catalogue: last refresh failed; ${old()}`);
  try {
    log(`catalogue: downloaded ${await refreshImpl()} datasets`);
  } catch (error) {
    if (age === Infinity) throw error;
    writeFileSync(failed, error.message);
    log(`catalogue: refresh failed (${error.message}); ${old()}`);
  }
}

export async function main(argv) {
  const [command, ...rest] = argv;
  const flag = (name) => {
    const i = rest.indexOf(name);
    if (i < 0) return undefined;
    return rest.splice(i, name === "--from" || name === "--limit" ? 2 : 1)[1] ?? true;
  };
  const from = flag("--from");
  const limit = Number(flag("--limit") ?? 40);
  const json = flag("--json");
  const check = flag("--check");

  if (command === "refresh") {
    console.log(`${await refresh({ from })} datasets indexed in ${indexDir()}`);
    return 0;
  }
  if ((command !== "find" && command !== "check") || !rest.length) {
    console.error("usage: finder.mjs find <words> [--limit N] [--json] [--check] | check <dataset id>... | refresh [--from catalog.csv]");
    return 2;
  }
  await ensureIndex();
  const records = await loadIndex();
  if (command === "check") {
    const wanted = records.filter((r) => rest.includes(r.id));
    for (const c of await checkLinks(wanted)) console.log(`${c.id}  ${c.status}  ${c.url ?? ""}`);
    return wanted.length === rest.length ? 0 : 1;
  }
  const { partial, results } = search(records, rest.join(" "));
  const shown = results.slice(0, limit);
  const links = check ? await checkLinks(shown) : [];
  if (json) {
    const rows = shown.map((r) => ({ ...r, freshness: freshness(r), link: datasetUrl(r.id), check: links.find((c) => c.id === r.id)?.status }));
    console.log(JSON.stringify({ partial, total: results.length, results: rows }, null, 2));
  } else {
    console.log(`${results.length} datasets${partial ? " matching only some of the words" : ""}, showing ${shown.length}`);
    for (const r of shown) console.log(format(r) + (check ? `\n  link: ${links.find((c) => c.id === r.id)?.status}` : ""));
  }
  return results.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
}
