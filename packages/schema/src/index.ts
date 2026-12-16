// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.
// Run `pnpm --filter @overprint/schema generate` to regenerate from record.schema.json.

export const NEWS_SOURCES = [
  "cna",
  "st",
  "asiaone",
  "independent",
  "mothership",
] as const;

export type NewsSource = (typeof NEWS_SOURCES)[number];

export const NEWS_FORMATS = [
  "news",
  "commentary",
  "explainer",
  "column",
  "lifestyle",
] as const;

export type NewsFormat = (typeof NEWS_FORMATS)[number];

export const RECORD_SCHEMA_VERSION = 1 as const;

export interface NewsRecord {
  id: string;
  native_id: string | null;
  source: NewsSource;
  sections: string[];
  subsection: string | null;
  format: NewsFormat;
  url: string;
  title: string;
  standfirst: string;
  published_at: string | null;
  fetched_at: string;
  schema_version: 1;
}
