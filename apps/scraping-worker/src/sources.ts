import { RECORD_SCHEMA_VERSION, type NewsFormat, type NewsRecord } from "@overprint/schema";
import { canonicaliseUrl, cleanText, computeRecordId, toUtcIso } from "./normalise.js";
import type { HeadMeta } from "./parsers/headmeta.js";
import type { RawRssItem } from "./parsers/rss.js";
import type { RawSitemapEntry } from "./parsers/sitemap.js";
import { ASIAONE_SOURCES } from "./sites/asiaone.js";
import { CNA_SOURCES } from "./sites/cna.js";
import { INDEPENDENT_SOURCES } from "./sites/independent.js";
import { MOTHERSHIP_SOURCES } from "./sites/mothership.js";
import { ST_SOURCES } from "./sites/st.js";
import type {
  ItemContext,
  RssSourceConfig,
  SitemapSourceConfig,
  SourceConfig,
} from "./sites/types.js";

export type {
  FormatRule,
  ItemContext,
  RssSourceConfig,
  SitemapSourceConfig,
  SourceConfig,
} from "./sites/types.js";

/**
 * All seven configured v1 feeds (§4), in polling order.
 * Each site's rules live in `src/sites/<site>.ts`; shared building blocks are
 * in `src/sites/shared.ts`.
 */
export const SOURCES: readonly SourceConfig[] = [
  ...CNA_SOURCES,
  ...ST_SOURCES,
  ...ASIAONE_SOURCES,
  ...INDEPENDENT_SOURCES,
  ...MOTHERSHIP_SOURCES,
];

const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function testPattern(pattern: RegExp, input: string): boolean {
  if (pattern.global || pattern.sticky) {
    pattern.lastIndex = 0;
  }
  return pattern.test(input);
}

function canonicaliseAllowedUrl(source: SourceConfig, rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    return null;
  }
  let canonical: string;
  try {
    canonical = canonicaliseUrl(trimmed);
  } catch {
    return null;
  }
  if (source.skipUrl !== undefined && testPattern(source.skipUrl, canonical)) {
    return null;
  }
  return canonical;
}

/**
 * Returns `true` when `rawUrl` is empty, is not a valid HTTP(S) URL, or matches `source.skipUrl`
 * after canonicalisation. Step 9 calls this before fetching an article `<head>`.
 */
export function shouldSkipUrl(source: SourceConfig, rawUrl: string): boolean {
  return canonicaliseAllowedUrl(source, rawUrl) === null;
}

function resolveFormat(source: SourceConfig, title: string, canonicalUrl: string): NewsFormat {
  for (const [pattern, format] of source.formatRules ?? []) {
    if (testPattern(pattern, title) || testPattern(pattern, canonicalUrl)) {
      return format;
    }
  }
  return "news";
}

function normaliseFetchedAt(fetchedAt: string): string {
  const trimmed = fetchedAt.trim();
  if (UTC_TIMESTAMP_PATTERN.test(trimmed)) {
    return trimmed;
  }
  const converted = toUtcIso(trimmed);
  if (converted === null) {
    throw new RangeError(`Invalid fetchedAt timestamp: ${fetchedAt}`);
  }
  return converted;
}

function applyStandfirst(source: SourceConfig, cleanedDescription: string): string {
  return source.standfirst ? source.standfirst(cleanedDescription) : cleanedDescription;
}

/**
 * Convert a parsed RSS `<item>` into a normalised `NewsRecord`, or `null` when the item has no
 * valid URL/title or matches `source.skipUrl`.
 */
export async function rssItemToRecord(
  source: RssSourceConfig,
  item: RawRssItem,
  fetchedAt: string,
): Promise<NewsRecord | null> {
  const url = canonicaliseAllowedUrl(source, item.link);
  if (url === null) {
    return null;
  }

  const title = cleanText(item.title);
  if (title === "") {
    return null;
  }

  const context: ItemContext = { url, guid: item.guid, categories: item.categories };
  const standfirst = applyStandfirst(source, cleanText(item.description));
  const native_id = source.nativeId?.(context) ?? null;
  const subsection = source.subsection?.(context) ?? null;
  const format = resolveFormat(source, title, url);
  const published_at = toUtcIso(item.pubDate);
  const fetched_at = normaliseFetchedAt(fetchedAt);
  const id = await computeRecordId(url);

  return {
    id,
    native_id,
    source: source.id,
    sections: [source.section],
    subsection,
    format,
    url,
    title,
    standfirst,
    published_at,
    fetched_at,
    schema_version: RECORD_SCHEMA_VERSION,
  };
}

/**
 * Convert a Mothership (or other `<head>`-enriched sitemap) entry and its parsed `<head>`
 * metadata into a normalised `NewsRecord`, or `null` when skipped or missing a title/URL.
 *
 * Falls back to `entry.loc` when `headMeta.canonicalUrl` is `null` (checking `shouldSkipUrl` on
 * both), and falls back to `entry.lastmod` when `headMeta.publishedTime` is `null`.
 */
export async function mothershipEntryToRecord(
  source: SitemapSourceConfig,
  entry: RawSitemapEntry,
  headMeta: HeadMeta,
  fetchedAt: string,
): Promise<NewsRecord | null> {
  const entryUrl = canonicaliseAllowedUrl(source, entry.loc);
  if (entryUrl === null) {
    return null;
  }

  let url = entryUrl;
  const rawCanonical = headMeta.canonicalUrl?.trim() ?? "";
  if (rawCanonical !== "") {
    let resolvedCanonical: string;
    try {
      resolvedCanonical = new URL(rawCanonical, entryUrl).toString();
    } catch {
      return null;
    }
    const allowedCanonical = canonicaliseAllowedUrl(source, resolvedCanonical);
    if (allowedCanonical === null) {
      return null;
    }
    url = allowedCanonical;
  }

  const title = cleanText(headMeta.ogTitle);
  if (title === "") {
    return null;
  }

  const context: ItemContext = { url, guid: null, categories: [] };
  const standfirst = applyStandfirst(source, cleanText(headMeta.ogDescription));
  const native_id = source.nativeId?.(context) ?? null;
  const subsection = source.subsection?.(context) ?? null;
  const format = resolveFormat(source, title, url);
  const published_at = toUtcIso(headMeta.publishedTime) ?? toUtcIso(entry.lastmod);
  const fetched_at = normaliseFetchedAt(fetchedAt);
  const id = await computeRecordId(url);

  return {
    id,
    native_id,
    source: source.id,
    sections: [source.section],
    subsection,
    format,
    url,
    title,
    standfirst,
    published_at,
    fetched_at,
    schema_version: RECORD_SCHEMA_VERSION,
  };
}
