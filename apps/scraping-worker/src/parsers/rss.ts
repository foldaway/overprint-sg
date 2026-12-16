import { childElements, findElements, readXmlText } from "./xml.js";

/**
 * One `<item>` of an RSS 2.0 feed, as written by the outlet.
 *
 * Text values are XML-decoded exactly once (CDATA unwrapped, entities decoded) and trimmed,
 * but HTML tags are NOT stripped. Pass `title` and `description` through `cleanText` in the
 * source rules (Step 8): ST `<description>` arrives as `<p>...</p>` after decoding, and
 * AsiaOne `&amp;nbsp;` arrives as `&nbsp;`, which `cleanText` decodes a second time.
 */
export interface RawRssItem {
  /** `""` when the item has no `<title>`. */
  readonly title: string;
  /** `""` when the item has no `<link>`. */
  readonly link: string;
  /** `null` when `<guid>` is missing or empty. */
  readonly guid: string | null;
  /** `null` when `<description>` is missing or empty (CNA Business: 18 of 20 items). */
  readonly description: string | null;
  /** Raw date text (RFC 822); `null` when missing or empty. Feed it to `toUtcIso`. */
  readonly pubDate: string | null;
  /**
   * Category labels in document order. Every `<category>` element is split on commas, each
   * label is trimmed, and empty labels are dropped, so CNA's single
   * `<category>Women ,CNA Lifestyle ,Singapore</category>` becomes
   * `["Women", "CNA Lifestyle", "Singapore"]` and the Independent's one-label CDATA tags give
   * one entry each. Labels are not de-duplicated or lower-cased. `[]` for feeds with none.
   */
  readonly categories: readonly string[];
}

const ITEM_CHILDREN: ReadonlySet<string> = new Set([
  "title",
  "link",
  "guid",
  "description",
  "pubDate",
  "category",
]);

/**
 * Parse an RSS 2.0 document into its items.
 *
 * Only the six fields above are read. All other children are located by their closing tag
 * and skipped without being decoded or copied. This matters for The Independent, whose
 * `<content:encoded>` holds the whole article (about 8 KB per item, 440 KB per feed).
 * Note: that feed also repeats the whole article inside `<description>`, which this parser
 * returns as written. Source rules must reduce it to a standfirst (`extractFirstSentence`).
 * Channel-level elements (`<title>`, `<pubDate>`, ...) are ignored because only the content of
 * `<item>` elements is scanned. Items without any of the fields still produce an item.
 */
export function parseRssFeed(xml: string): RawRssItem[] {
  const items: RawRssItem[] = [];
  for (const item of findElements(xml, "item")) {
    let title = "";
    let link = "";
    let guid: string | null = null;
    let description: string | null = null;
    let pubDate: string | null = null;
    const categories: string[] = [];

    for (const child of childElements(item.inner, ITEM_CHILDREN)) {
      const text = readXmlText(child.inner);
      switch (child.name) {
        case "title":
          title = text;
          break;
        case "link":
          link = text;
          break;
        case "guid":
          guid = text === "" ? null : text;
          break;
        case "description":
          description = text === "" ? null : text;
          break;
        case "pubDate":
          pubDate = text === "" ? null : text;
          break;
        default:
          for (const label of text.split(",")) {
            const trimmed = label.trim();
            if (trimmed !== "") {
              categories.push(trimmed);
            }
          }
      }
    }
    items.push({ title, link, guid, description, pubDate, categories });
  }
  return items;
}
