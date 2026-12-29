import { subsectionFromUrl } from "./shared.js";
import type { FormatRule, RssSourceConfig } from "./types.js";

/**
 * ST puts the subsection in three-segment paths (`/singapore/<sub>/<slug>`,
 * `/business/<sub>/<slug>`). Two-segment `/business/<slug>` paths give
 * `subsection: null`.
 */
const shared = {
  id: "st",
  kind: "rss",
  alertWindowHours: 6,
  skipUrl: /\/st-live-/i,
  formatRules: [
    [/^(?:Commentary|Opinion)\s*:|\/opinion\//i, "commentary"],
    [/^ST Explains\s*:/i, "explainer"],
    [/^(?:askST\b|ST Headstart\s*:)/i, "column"],
    [/\/life\//i, "lifestyle"],
  ] satisfies FormatRule[],
} as const;

export const ST_SOURCES: readonly RssSourceConfig[] = [
  {
    ...shared,
    section: "singapore",
    url: "https://www.straitstimes.com/news/singapore/rss.xml",
    subsection: subsectionFromUrl(/straitstimes\.com\/singapore\/([a-z0-9-]+)\//i),
  },
  {
    ...shared,
    section: "business",
    url: "https://www.straitstimes.com/news/business/rss.xml",
    subsection: subsectionFromUrl(/straitstimes\.com\/business\/([a-z0-9-]+)\//i),
  },
];
