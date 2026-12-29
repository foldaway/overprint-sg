import { LIVE_BLOG, firstSentenceOfRunOnText, nativeIdFromGuid } from "./shared.js";
import type { RssSourceConfig } from "./types.js";

/**
 * AsiaOne uses flat `/singapore/<slug>` paths with no `<category>`, so
 * `subsection` is `null`. The numeric Drupal node ID is in `<guid>`.
 * `<description>` holds most of the article with paragraphs joined without
 * a space, so only the first sentence is kept.
 */
export const ASIAONE_SOURCES: readonly RssSourceConfig[] = [
  {
    id: "asiaone",
    section: "singapore",
    kind: "rss",
    url: "https://www.asiaone.com/rss-feed/2",
    alertWindowHours: 6,
    nativeId: nativeIdFromGuid(/^(\d+)$/),
    standfirst: firstSentenceOfRunOnText,
    skipUrl: LIVE_BLOG,
    formatRules: [
      [/^(?:Commentary|Opinion)\s*:|\/commentary\//i, "commentary"],
      [/\/lifestyle\//i, "lifestyle"],
    ],
  },
];
