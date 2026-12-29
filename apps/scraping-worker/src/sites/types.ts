import type { NewsFormat, NewsSource } from "@overprint/schema";

/**
 * First matching `[pattern, format]` rule wins; unmatched items default to `"news"`.
 * Each pattern is tested against both the cleaned `title` and the canonical `url`.
 */
export type FormatRule = readonly [pattern: RegExp, format: NewsFormat];

/** What a site hook can look at when it reads one item. */
export interface ItemContext {
  /** Canonical article URL. */
  readonly url: string;
  /** RSS `<guid>`, or `null` (always `null` for sitemap sources). */
  readonly guid: string | null;
  /** RSS `<category>` labels, in feed order (always empty for sitemap sources). */
  readonly categories: readonly string[];
}

interface BaseSourceConfig {
  readonly id: NewsSource;
  readonly section: string;
  readonly url: string;
  readonly alertWindowHours: number;
  /** URLs that match are never stored (live blogs, listing pages). */
  readonly skipUrl?: RegExp;
  readonly formatRules?: readonly FormatRule[];
  /** Outlet article ID. Default: `null`. */
  readonly nativeId?: (item: ItemContext) => string | null;
  /** Fine-grained subsection. Default: `null`. */
  readonly subsection?: (item: ItemContext) => string | null;
  /** Turn the cleaned description into the standfirst. Default: keep it as is. */
  readonly standfirst?: (cleanedDescription: string) => string;
}

export interface RssSourceConfig extends BaseSourceConfig {
  readonly kind: "rss";
}

export interface SitemapSourceConfig extends BaseSourceConfig {
  readonly kind: "sitemap";
  readonly headMeta: true;
}

export type SourceConfig = RssSourceConfig | SitemapSourceConfig;
