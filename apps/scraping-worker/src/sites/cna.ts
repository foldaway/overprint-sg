import { nativeIdFromUrl } from "./shared.js";
import type { FormatRule, RssSourceConfig } from "./types.js";

const FEED_URL = "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=";

/**
 * CNA uses flat `/singapore/<slug>-<id>` and `/business/<slug>-<id>` URLs and
 * cross-section `<category>` labels (`Singapore`, `Business`, `World`), so
 * `subsection` stays `null`.
 */
const shared = {
  id: "cna",
  kind: "rss",
  alertWindowHours: 6,
  nativeId: nativeIdFromUrl(/-(\d+)(?:\/)?$/),
  skipUrl: /live-blog|\/cna-now-/i,
  formatRules: [
    [/^Commentary\s*:|\/commentary\//i, "commentary"],
    [/^(?:CNA Explains|Explainer)\s*[-:]|\/cna-explains\//i, "explainer"],
    [/\/lifestyle\//i, "lifestyle"],
  ] satisfies FormatRule[],
} as const;

export const CNA_SOURCES: readonly RssSourceConfig[] = [
  { ...shared, section: "singapore", url: `${FEED_URL}10416` },
  { ...shared, section: "business", url: `${FEED_URL}6936` },
];
