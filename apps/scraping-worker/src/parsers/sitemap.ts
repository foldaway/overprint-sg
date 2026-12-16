import { childElements, findElements, readXmlText } from "./xml.js";

/** One `<url>` of an XML sitemap. */
export interface RawSitemapEntry {
  /** Page URL, trimmed and XML-decoded (CDATA is unwrapped). */
  readonly loc: string;
  /** Raw `<lastmod>` text (W3C datetime, e.g. `2026-12-15T15:06:47+08:00`), else `null`. */
  readonly lastmod: string | null;
}

const URL_CHILDREN: ReadonlySet<string> = new Set(["loc", "lastmod"]);

/**
 * Parse a `<urlset>` sitemap into entries, in document order.
 *
 * Entries without a non-empty `<loc>` are dropped. Extension elements such as
 * `<image:image><image:loc>` are skipped, so an image URL is never mistaken for the page URL.
 * Sitemap index files (`<sitemapindex>`) are not supported.
 */
export function parseSitemap(xml: string): RawSitemapEntry[] {
  const entries: RawSitemapEntry[] = [];
  for (const url of findElements(xml, "url")) {
    let loc = "";
    let lastmod: string | null = null;
    for (const child of childElements(url.inner, URL_CHILDREN)) {
      const text = readXmlText(child.inner);
      if (child.name === "loc") {
        loc = text;
      } else if (text !== "") {
        lastmod = text;
      }
    }
    if (loc !== "") {
      entries.push({ loc, lastmod });
    }
  }
  return entries;
}
