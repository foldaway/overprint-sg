import {
  COMMENTARY_PREFIX_RULE,
  LIVE_BLOG,
  firstSentence,
  subsectionFromFirstCategory,
} from "./shared.js";
import type { RssSourceConfig } from "./types.js";

/**
 * The Independent carries topic labels in `<category>` (`Singapore Politics`,
 * `Lifestyle`, `Sports`, ...), used as kebab-case `subsection` values. Every
 * item stays under `sections: ["singapore"]`. `<description>` holds the full
 * article, so only the first sentence is kept.
 */
export const INDEPENDENT_SOURCES: readonly RssSourceConfig[] = [
  {
    id: "independent",
    section: "singapore",
    kind: "rss",
    url: "https://theindependent.sg/feed.xml",
    alertWindowHours: 12,
    subsection: subsectionFromFirstCategory,
    standfirst: firstSentence,
    skipUrl: LIVE_BLOG,
    formatRules: [COMMENTARY_PREFIX_RULE],
  },
];
