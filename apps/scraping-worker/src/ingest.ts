/**
 * Hourly feed ingestion for the scraping worker (Step 9).
 *
 * Cloudflare Workers compatible: no Node imports. `fetchFn` and `now` can be injected for tests.
 *
 * Subrequest budget per run (Workers allow 50 on the free plan): 7 feed requests, at most
 * `MAX_NEW_HEAD_FETCHES` Mothership `<head>` requests, and per feed one lookup query plus one
 * `db.batch` write (14 D1 calls) -- at most 41 in total, which leaves room for the alert check.
 */
import { RECORD_SCHEMA_VERSION, type NewsRecord } from "@overprint/schema";
import type { Env } from "./env.js";
import { buildUserAgent, canonicaliseUrl, computeRecordId } from "./normalise.js";
import { parseHeadMeta, readHeadHtml } from "./parsers/headmeta.js";
import { parseRssFeed } from "./parsers/rss.js";
import { parseSitemap } from "./parsers/sitemap.js";
import {
  SOURCES,
  mothershipEntryToRecord,
  rssItemToRecord,
  shouldSkipUrl,
  type RssSourceConfig,
  type SitemapSourceConfig,
  type SourceConfig,
} from "./sources.js";

/** Maximum number of new Mothership article `<head>` requests per run. */
export const MAX_NEW_HEAD_FETCHES = 20;
/** Per-request timeout (feed, sitemap, article `<head>`, webhook). */
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
/** D1 allows 100 bound parameters per query; stay well below it. */
const ID_LOOKUP_CHUNK_SIZE = 90;

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface IngestOptions {
  /** HTTP client. Defaults to the global `fetch`. */
  fetchFn?: FetchFn;
  /** Clock. Defaults to `() => new Date()`. */
  now?: () => Date;
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number;
  /** Cap on new Mothership `<head>` requests per run. */
  maxHeadFetches?: number;
}

export interface Counts {
  inserted: number;
  sectionsMerged: number;
  unchanged: number;
  skipped: number;
  errors: number;
}

export interface FeedSummary extends Counts {
  source: SourceConfig["id"];
  section: string;
  url: string;
  /** `false` when the feed itself could not be fetched, parsed or written. */
  ok: boolean;
  /** Message of the feed-level failure, when `ok` is `false`. */
  error?: string;
}

export interface IngestSummary {
  startedAt: string;
  feeds: FeedSummary[];
  totals: Counts;
}

/** `YYYY-MM-DDTHH:MM:SSZ` (whole seconds), the only timestamp format stored in D1. */
export function toWholeSecondIso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  // Resolve the global at call time (never store it unbound) so stubs and Workers both work.
  return fetch(input, init);
}

interface ResolvedOptions {
  fetchFn: FetchFn;
  now: () => Date;
  timeoutMs: number;
  maxHeadFetches: number;
}

function resolveOptions(options: IngestOptions): ResolvedOptions {
  return {
    fetchFn: options.fetchFn ?? defaultFetch,
    now: options.now ?? (() => new Date()),
    timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    maxHeadFetches: options.maxHeadFetches ?? MAX_NEW_HEAD_FETCHES,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function logError(event: string, details: Record<string, unknown>): void {
  console.error(JSON.stringify({ level: "error", event, ...details }));
}

function emptyCounts(): Counts {
  return { inserted: 0, sectionsMerged: 0, unchanged: 0, skipped: 0, errors: 0 };
}

function requestInit(env: Env, timeoutMs: number): RequestInit {
  return {
    headers: { "User-Agent": buildUserAgent(env.USER_AGENT_CONTACT) },
    signal: AbortSignal.timeout(timeoutMs),
  };
}

async function fetchOk(
  env: Env,
  opts: ResolvedOptions,
  url: string,
): Promise<Response> {
  const response = await opts.fetchFn(url, requestInit(env, opts.timeoutMs));
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response;
}

function* chunks<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let index = 0; index < items.length; index += size) {
    yield items.slice(index, index + size);
  }
}

/** Returns the stored `sections` JSON text of every record that already exists, keyed by id. */
async function loadExistingSections(
  db: D1Database,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const existing = new Map<string, string>();
  for (const chunk of chunks(ids, ID_LOOKUP_CHUNK_SIZE)) {
    const placeholders = chunk.map(() => "?").join(", ");
    const result = await db
      .prepare(`SELECT id, sections FROM records WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all<{ id: string; sections: string }>();
    for (const row of result.results) {
      existing.set(row.id, row.sections);
    }
  }
  return existing;
}

function parseSections(raw: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === "string")) {
      return parsed as string[];
    }
  } catch {
    // Fall through: unreadable JSON is reported by the caller.
  }
  return null;
}

/**
 * Write `records` using the A8 policy:
 * - unknown id: insert with `updated_at = fetched_at`;
 * - known id: keep every first-seen column, and only when `sections` gains a new section
 *   write `sections` and `updated_at = nowIso`. Otherwise the row is not touched.
 */
async function upsertRecords(
  db: D1Database,
  records: readonly NewsRecord[],
  existing: ReadonlyMap<string, string>,
  nowIso: string,
  counts: Counts,
): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  const kinds: ("insert" | "merge")[] = [];

  for (const record of records) {
    const storedSections = existing.get(record.id);
    if (storedSections === undefined) {
      statements.push(
        db
          .prepare(
            `INSERT INTO records (
              id, native_id, source, sections, subsection, format,
              url, title, standfirst, published_at, fetched_at, updated_at, schema_version
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO NOTHING`,
          )
          .bind(
            record.id,
            record.native_id,
            record.source,
            JSON.stringify(record.sections),
            record.subsection,
            record.format,
            record.url,
            record.title,
            record.standfirst,
            record.published_at,
            record.fetched_at,
            record.fetched_at,
            RECORD_SCHEMA_VERSION,
          ),
      );
      kinds.push("insert");
      continue;
    }

    const currentSections = parseSections(storedSections);
    if (currentSections === null) {
      counts.errors += 1;
      logError("ingest.bad-sections", { id: record.id, sections: storedSections });
      continue;
    }
    const added = record.sections.filter((section) => !currentSections.includes(section));
    if (added.length === 0) {
      counts.unchanged += 1;
      continue;
    }
    statements.push(
      db
        .prepare("UPDATE records SET sections = ?, updated_at = ? WHERE id = ?")
        .bind(JSON.stringify([...currentSections, ...added]), nowIso, record.id),
    );
    kinds.push("merge");
  }

  if (statements.length === 0) {
    return;
  }
  const results = await db.batch(statements);
  results.forEach((result, index) => {
    const changed = result.meta.changes > 0;
    if (kinds[index] === "insert") {
      // A concurrent run may have inserted the row first; then nothing changed here.
      counts[changed ? "inserted" : "unchanged"] += 1;
    } else {
      counts[changed ? "sectionsMerged" : "unchanged"] += 1;
    }
  });
}

async function ingestRssFeed(
  env: Env,
  source: RssSourceConfig,
  opts: ResolvedOptions,
  nowIso: string,
  counts: Counts,
): Promise<void> {
  const response = await fetchOk(env, opts, source.url);
  const items = parseRssFeed(await response.text());

  const records = new Map<string, NewsRecord>();
  for (const item of items) {
    const record = await rssItemToRecord(source, item, nowIso);
    if (record === null || records.has(record.id)) {
      counts.skipped += 1;
      continue;
    }
    records.set(record.id, record);
  }

  const existing = await loadExistingSections(env.DB, [...records.keys()]);
  await upsertRecords(env.DB, [...records.values()], existing, nowIso, counts);
}

async function ingestSitemapFeed(
  env: Env,
  source: SitemapSourceConfig,
  opts: ResolvedOptions,
  nowIso: string,
  counts: Counts,
): Promise<void> {
  const response = await fetchOk(env, opts, source.url);
  const entries = parseSitemap(await response.text());

  // Filter first: skipped URLs cost neither a D1 lookup nor a `<head>` request.
  const candidates = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    if (shouldSkipUrl(source, entry.loc)) {
      counts.skipped += 1;
      continue;
    }
    let id: string;
    try {
      id = await computeRecordId(canonicaliseUrl(entry.loc));
    } catch {
      counts.skipped += 1;
      continue;
    }
    if (candidates.has(id)) {
      counts.skipped += 1;
      continue;
    }
    candidates.set(id, entry);
  }

  const existing = await loadExistingSections(env.DB, [...candidates.keys()]);
  const newEntries = [...candidates].filter(([id]) => !existing.has(id)).map(([, entry]) => entry);
  counts.unchanged += candidates.size - newEntries.length;

  // The remainder is picked up by a later run (it is still absent from D1 then).
  counts.skipped += Math.max(0, newEntries.length - opts.maxHeadFetches);

  const records: NewsRecord[] = [];
  for (const entry of newEntries.slice(0, opts.maxHeadFetches)) {
    try {
      const articleResponse = await fetchOk(env, opts, entry.loc);
      const headMeta = parseHeadMeta(await readHeadHtml(articleResponse));
      const record = await mothershipEntryToRecord(source, entry, headMeta, nowIso);
      if (record === null) {
        counts.skipped += 1;
      } else {
        records.push(record);
      }
    } catch (error) {
      counts.errors += 1;
      logError("ingest.head-failed", { url: entry.loc, error: errorMessage(error) });
    }
  }

  await upsertRecords(env.DB, records, new Map(), nowIso, counts);
}

async function ingestFeed(
  env: Env,
  source: SourceConfig,
  opts: ResolvedOptions,
  nowIso: string,
): Promise<FeedSummary> {
  const counts = emptyCounts();
  const summary: FeedSummary = {
    source: source.id,
    section: source.section,
    url: source.url,
    ok: true,
    ...counts,
  };
  try {
    if (source.kind === "rss") {
      await ingestRssFeed(env, source, opts, nowIso, counts);
    } else {
      await ingestSitemapFeed(env, source, opts, nowIso, counts);
    }
  } catch (error) {
    summary.ok = false;
    summary.error = errorMessage(error);
    counts.errors += 1;
    logError("ingest.feed-failed", {
      source: source.id,
      section: source.section,
      url: source.url,
      error: summary.error,
    });
  }
  return { ...summary, ...counts };
}

/**
 * Poll every feed in `SOURCES` one after another. A failing feed is recorded in the summary and
 * never stops the others. Sequential order keeps cross-feed `sections[]` merges deterministic
 * (e.g. `["singapore", "business"]` for an article that is in both CNA feeds).
 */
export async function ingestAllFeeds(
  env: Env,
  options: IngestOptions = {},
): Promise<IngestSummary> {
  const opts = resolveOptions(options);
  const nowIso = toWholeSecondIso(opts.now());

  const feeds: FeedSummary[] = [];
  for (const source of SOURCES) {
    feeds.push(await ingestFeed(env, source, opts, nowIso));
  }

  const totals = emptyCounts();
  for (const feed of feeds) {
    totals.inserted += feed.inserted;
    totals.sectionsMerged += feed.sectionsMerged;
    totals.unchanged += feed.unchanged;
    totals.skipped += feed.skipped;
    totals.errors += feed.errors;
  }
  return { startedAt: nowIso, feeds, totals };
}
