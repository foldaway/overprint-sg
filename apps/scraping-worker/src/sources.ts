import {
  RECORD_SCHEMA_VERSION,
  type NewsFormat,
  type NewsRecord,
  type NewsSource,
} from "@overprint/schema";
import {
  canonicaliseUrl,
  cleanText,
  computeRecordId,
  extractFirstSentence,
  separateRunOnSentences,
  toUtcIso,
} from "./normalise.js";
import type { HeadMeta } from "./parsers/headmeta.js";
import type { RawRssItem } from "./parsers/rss.js";
import type { RawSitemapEntry } from "./parsers/sitemap.js";

/**
 * First matching `[pattern, format]` rule wins; unmatched items default to `"news"`.
 * Each pattern is tested against both the cleaned `title` and the canonical `url`.
 */
export type FormatRule = readonly [pattern: RegExp, format: NewsFormat];

interface BaseSourceConfig {
  readonly id: NewsSource;
  readonly section: string;
  readonly url: string;
  readonly alertWindowHours: number;
  readonly nativeId?: RegExp;
  readonly subsectionFromUrl?: RegExp;
  readonly skipUrl?: RegExp;
  readonly formatRules?: readonly FormatRule[];
}

export interface RssSourceConfig extends BaseSourceConfig {
  readonly kind: "rss";
  /** Extract `native_id` from `<guid>` when the article URL carries no numeric ID (AsiaOne). */
  readonly nativeIdFromGuid?: RegExp;
  /** Map the first non-empty `<category>` label to a kebab-case `subsection` (The Independent). */
  readonly subsectionFromCategory?: boolean;
  /** Keep only the first sentence of cleaned `<description>` (The Independent and AsiaOne full-text feeds). */
  readonly firstSentenceStandfirst?: boolean;
  /** Feed joins paragraphs with no whitespace ("money.However"); separate sentences before cutting (AsiaOne). */
  readonly runOnParagraphs?: boolean;
}

export interface SitemapSourceConfig extends BaseSourceConfig {
  readonly kind: "sitemap";
  readonly headMeta: true;
}

export type SourceConfig = RssSourceConfig | SitemapSourceConfig;

const CNA_NATIVE_ID = /-(\d+)(?:\/)?$/;
const CNA_SKIP_URL = /live-blog|\/cna-now-/i;
const CNA_FORMAT_RULES: readonly FormatRule[] = [
  [/^Commentary\s*:|\/commentary\//i, "commentary"],
  [/^(?:CNA Explains|Explainer)\s*[-:]|\/cna-explains\//i, "explainer"],
  [/\/lifestyle\//i, "lifestyle"],
];

const ST_SKIP_URL = /\/st-live-/i;
const ST_FORMAT_RULES: readonly FormatRule[] = [
  [/^(?:Commentary|Opinion)\s*:|\/opinion\//i, "commentary"],
  [/^ST Explains\s*:/i, "explainer"],
  [/^(?:askST\b|ST Headstart\s*:)/i, "column"],
  [/\/life\//i, "lifestyle"],
];

/**
 * Only standard `/YYYY/MM/<slug>/` Mothership article paths are kept.
 * Skips the homepage (`https://mothership.sg/`), listing pages (`/category/`, `/tag/`,
 * `/author/`, `/feed/`), `robots.txt`-disallowed `/fb/` and `/amp/` subpaths, and live blogs.
 */
const MOTHERSHIP_SKIP_URL =
  /^(?!https?:\/\/(?:www\.)?mothership\.sg\/\d{4}\/\d{2}\/(?!(?:fb|amp)(?:\/|$))[^/]+\/?$)|live-blog/i;

/**
 * All seven configured v1 feeds (§4).
 *
 * Subsection notes from fixture inspection:
 * - CNA Singapore & Business use flat `/singapore/<slug>-<id>` and `/business/<slug>-<id>` URLs
 *   and top-level cross-section `<category>` labels (`Singapore`, `Business`, `World`), so
 *   `subsection` is kept `null`.
 * - ST Singapore & Business encode subsections in three-segment paths (`/singapore/<sub>/<slug>`,
 *   `/business/<sub>/<slug>`); two-segment `/business/<slug>` paths yield `subsection: null`.
 * - AsiaOne uses flat `/singapore/<slug>` (or `/money/<slug>`) paths without `<category>`, so
 *   `subsection` is `null`, while numeric Drupal IDs live in `<guid>`.
 * - The Independent carries topic labels in `<category>` (`Singapore Politics`, `Lifestyle`,
 *   `Sports`, ...), which are normalised to kebab-case `subsection` values while keeping every
 *   item under `sections: ["singapore"]`.
 */
export const SOURCES: readonly SourceConfig[] = [
  {
    id: "cna",
    section: "singapore",
    kind: "rss",
    url: "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=10416",
    alertWindowHours: 6,
    nativeId: CNA_NATIVE_ID,
    skipUrl: CNA_SKIP_URL,
    formatRules: CNA_FORMAT_RULES,
  },
  {
    id: "cna",
    section: "business",
    kind: "rss",
    url: "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=6936",
    alertWindowHours: 6,
    nativeId: CNA_NATIVE_ID,
    skipUrl: CNA_SKIP_URL,
    formatRules: CNA_FORMAT_RULES,
  },
  {
    id: "st",
    section: "singapore",
    kind: "rss",
    url: "https://www.straitstimes.com/news/singapore/rss.xml",
    alertWindowHours: 6,
    subsectionFromUrl: /straitstimes\.com\/singapore\/([a-z0-9-]+)\//i,
    skipUrl: ST_SKIP_URL,
    formatRules: ST_FORMAT_RULES,
  },
  {
    id: "st",
    section: "business",
    kind: "rss",
    url: "https://www.straitstimes.com/news/business/rss.xml",
    alertWindowHours: 6,
    subsectionFromUrl: /straitstimes\.com\/business\/([a-z0-9-]+)\//i,
    skipUrl: ST_SKIP_URL,
    formatRules: ST_FORMAT_RULES,
  },
  {
    id: "asiaone",
    section: "singapore",
    kind: "rss",
    url: "https://www.asiaone.com/rss-feed/2",
    alertWindowHours: 6,
    nativeIdFromGuid: /^(\d+)$/,
    firstSentenceStandfirst: true,
    runOnParagraphs: true,
    skipUrl: /live-blog/i,
    formatRules: [
      [/^(?:Commentary|Opinion)\s*:|\/commentary\//i, "commentary"],
      [/\/lifestyle\//i, "lifestyle"],
    ],
  },
  {
    id: "independent",
    section: "singapore",
    kind: "rss",
    url: "https://theindependent.sg/feed.xml",
    alertWindowHours: 12,
    subsectionFromCategory: true,
    firstSentenceStandfirst: true,
    skipUrl: /live-blog/i,
    formatRules: [[/^(?:Commentary|Opinion)\s*:/i, "commentary"]],
  },
  {
    id: "mothership",
    section: "singapore",
    kind: "sitemap",
    url: "https://mothership.sg/feed/",
    alertWindowHours: 6,
    headMeta: true,
    skipUrl: MOTHERSHIP_SKIP_URL,
    formatRules: [[/^(?:Commentary|Opinion)\s*:/i, "commentary"]],
  },
];

const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function testPattern(pattern: RegExp, input: string): boolean {
  if (pattern.global || pattern.sticky) {
    pattern.lastIndex = 0;
  }
  return pattern.test(input);
}

function execPattern(pattern: RegExp, input: string): RegExpExecArray | null {
  if (pattern.global || pattern.sticky) {
    pattern.lastIndex = 0;
  }
  return pattern.exec(input);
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

function extractCapture(pattern: RegExp | undefined, input: string): string | null {
  if (pattern === undefined) {
    return null;
  }
  const match = execPattern(pattern, input);
  const value = (match?.[1] ?? match?.[0])?.trim();
  return value ? value : null;
}

function extractSubsectionFromUrl(source: BaseSourceConfig, canonicalUrl: string): string | null {
  if (source.subsectionFromUrl === undefined) {
    return null;
  }
  // Strip any trailing slash so a 2-segment `/section/<slug>/` path is never mistaken for `<sub>/`.
  const withoutTrailingSlash = canonicalUrl.replace(/\/+$/, "");
  const match = execPattern(source.subsectionFromUrl, withoutTrailingSlash);
  const subsection = match?.[1]?.trim().toLowerCase();
  return subsection ? subsection : null;
}

function slugifyCategory(rawCategory: string): string | null {
  const slug = cleanText(rawCategory)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? null : slug;
}

function extractCategorySubsection(categories: readonly string[]): string | null {
  for (const category of categories) {
    const slug = slugifyCategory(category);
    if (slug !== null) {
      return slug;
    }
  }
  return null;
}

function resolveFormat(source: BaseSourceConfig, title: string, canonicalUrl: string): NewsFormat {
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

  const cleanedText = cleanText(item.description);
  const cleanedDescription = source.runOnParagraphs
    ? separateRunOnSentences(cleanedText)
    : cleanedText;
  const standfirst = source.firstSentenceStandfirst
    ? extractFirstSentence(cleanedDescription)
    : cleanedDescription;

  const native_id =
    extractCapture(source.nativeId, url) ??
    (item.guid !== null ? extractCapture(source.nativeIdFromGuid, item.guid) : null);

  const subsection =
    extractSubsectionFromUrl(source, url) ??
    (source.subsectionFromCategory ? extractCategorySubsection(item.categories) : null);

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

  const standfirst = cleanText(headMeta.ogDescription);
  const native_id = extractCapture(source.nativeId, url);
  const subsection = extractSubsectionFromUrl(source, url);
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
