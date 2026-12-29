import { COMMENTARY_PREFIX_RULE } from "./shared.js";
import type { SitemapSourceConfig } from "./types.js";

/**
 * Only standard `/YYYY/MM/<slug>/` Mothership article paths are kept.
 * Skips the homepage, listing pages (`/category/`, `/tag/`, `/author/`,
 * `/feed/`), the `robots.txt`-disallowed `/fb/` and `/amp/` subpaths, and
 * live blogs.
 */
const SKIP_URL =
  /^(?!https?:\/\/(?:www\.)?mothership\.sg\/\d{4}\/\d{2}\/(?!(?:fb|amp)(?:\/|$))[^/]+\/?$)|live-blog/i;

export const MOTHERSHIP_SOURCES: readonly SitemapSourceConfig[] = [
  {
    id: "mothership",
    section: "singapore",
    kind: "sitemap",
    url: "https://mothership.sg/feed/",
    alertWindowHours: 6,
    headMeta: true,
    skipUrl: SKIP_URL,
    formatRules: [COMMENTARY_PREFIX_RULE],
  },
];
