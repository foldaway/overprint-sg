import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { NEWS_SOURCES, type NewsRecord } from "@overprint/schema";
import { cleanText } from "../src/normalise.js";
import { parseHeadMeta, type HeadMeta } from "../src/parsers/headmeta.js";
import { parseRssFeed, type RawRssItem } from "../src/parsers/rss.js";
import { parseSitemap } from "../src/parsers/sitemap.js";
import {
  SOURCES,
  mothershipEntryToRecord,
  rssItemToRecord,
  shouldSkipUrl,
  type RssSourceConfig,
  type SitemapSourceConfig,
  type SourceConfig,
} from "../src/sources.js";

const FETCHED_AT = "2026-12-16T01:05:00Z";

const schemaPath = fileURLToPath(
  new URL("../../../packages/schema/record.schema.json", import.meta.url).href,
);
const recordSchema = JSON.parse(readFileSync(schemaPath, "utf8")) as Record<string, unknown>;

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateRecord = ajv.compile(recordSchema);

function assertValidSchemaRecord(record: NewsRecord): void {
  const valid = validateRecord(record);
  if (!valid) {
    throw new Error(
      `Record failed record.schema.json validation: ${ajv.errorsText(validateRecord.errors)}`,
    );
  }
}

function fixture(filename: string): string {
  return readFileSync(
    fileURLToPath(new URL(`./fixtures/${filename}`, import.meta.url).href),
    "utf8",
  );
}

function getRssSource(id: RssSourceConfig["id"], section: string): RssSourceConfig {
  const found = SOURCES.find(
    (source): source is RssSourceConfig =>
      source.kind === "rss" && source.id === id && source.section === section,
  );
  if (!found) {
    throw new Error(`Missing RSS source config for ${id}/${section}`);
  }
  return found;
}

function getMothershipSource(): SitemapSourceConfig {
  const found = SOURCES.find(
    (source): source is SitemapSourceConfig =>
      source.kind === "sitemap" && source.id === "mothership",
  );
  if (!found) {
    throw new Error("Missing Mothership sitemap source config");
  }
  return found;
}

function makeRssItem(overrides: Partial<RawRssItem> = {}): RawRssItem {
  return {
    title: "Sample Singapore headline",
    link: "https://www.channelnewsasia.com/singapore/sample-story-6718801",
    guid: "https://www.channelnewsasia.com/singapore/sample-story-6718801",
    description: "Sample one-line standfirst.",
    pubDate: "Wed, 16 Dec 2026 08:00:00 +0800",
    categories: ["Singapore"],
    ...overrides,
  };
}

describe("SOURCES configuration", () => {
  it("defines all 7 feeds covering every configured outlet and alert window", () => {
    expect(SOURCES).toHaveLength(7);
    expect(SOURCES.map((s: SourceConfig) => `${s.id}:${s.section}:${s.kind}`)).toEqual([
      "cna:singapore:rss",
      "cna:business:rss",
      "st:singapore:rss",
      "st:business:rss",
      "asiaone:singapore:rss",
      "independent:singapore:rss",
      "mothership:singapore:sitemap",
    ]);

    const configuredOutlets = new Set(SOURCES.map((s) => s.id));
    expect([...configuredOutlets].sort()).toEqual([...NEWS_SOURCES].sort());

    for (const source of SOURCES) {
      expect(source.alertWindowHours).toBe(source.id === "independent" ? 12 : 6);
    }
    expect(getMothershipSource().headMeta).toBe(true);
  });
});

describe("fixture-to-record integration and record.schema.json validation", () => {
  it.each([
    ["cna", "singapore", "cna-singapore.xml", 20],
    ["cna", "business", "cna-business.xml", 20],
    ["st", "singapore", "st-singapore.xml", 43],
    ["st", "business", "st-business.xml", 34],
    ["asiaone", "singapore", "asiaone-singapore.xml", 10],
    ["independent", "singapore", "independent.xml", 12],
  ] as const)(
    "converts %s (%s) fixture (%s) into %i schema-valid NewsRecords",
    async (id, section, filename, expectedCount) => {
      const source = getRssSource(id, section);
      const items = parseRssFeed(fixture(filename));
      expect(items).toHaveLength(expectedCount);

      const records: NewsRecord[] = [];
      for (const item of items) {
        const record = await rssItemToRecord(source, item, FETCHED_AT);
        expect(record).not.toBeNull();
        assertValidSchemaRecord(record!);
        expect(record!.source).toBe(id);
        expect(record!.sections).toEqual([section]);
        expect(record!.fetched_at).toBe(FETCHED_AT);
        expect(record!.schema_version).toBe(1);
        expect(record!.published_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        expect(record!.title).not.toContain("\u00a0");
        expect(record!.standfirst).not.toContain("\u00a0");
        expect(record!.standfirst).not.toMatch(/<\/?[a-z][^>]*>/i);
        records.push(record!);
      }

      expect(records).toHaveLength(expectedCount);
    },
  );

  it("converts mothership-sitemap.xml + mothership-article-head.html into 10 schema-valid NewsRecords and skips the homepage", async () => {
    const source = getMothershipSource();
    const entries = parseSitemap(fixture("mothership-sitemap.xml"));
    const headMeta = parseHeadMeta(fixture("mothership-article-head.html"));
    expect(entries).toHaveLength(11);

    expect(entries[0]?.loc).toBe("https://mothership.sg");
    expect(shouldSkipUrl(source, entries[0]!.loc)).toBe(true);
    expect(await mothershipEntryToRecord(source, entries[0]!, headMeta, FETCHED_AT)).toBeNull();

    const records: NewsRecord[] = [];
    for (const entry of entries.slice(1)) {
      expect(shouldSkipUrl(source, entry.loc)).toBe(false);
      const record = await mothershipEntryToRecord(source, entry, headMeta, FETCHED_AT);
      expect(record).not.toBeNull();
      assertValidSchemaRecord(record!);
      records.push(record!);
    }

    expect(records).toHaveLength(10);

    // Entry 3 in mothership-sitemap.xml is the exact article whose <head> was captured.
    const hdbRecord = records.find((record) =>
      record.url.includes("hdb-write-off-under-collected-season-parking"),
    );
    expect(hdbRecord).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{40}$/),
      native_id: null,
      source: "mothership",
      sections: ["singapore"],
      subsection: null,
      format: "news",
      url: "https://mothership.sg/2026/12/hdb-write-off-under-collected-season-parking/",
      title: "HDB to seek board approval to write off S$970,000 in under-collected season parking fees",
      standfirst: "Recovery is not feasible as substantial historical tracing is required.",
      published_at: "2026-12-15T07:06:47Z",
      fetched_at: FETCHED_AT,
      schema_version: 1,
    });
  });
});

describe("source-specific rules and edge cases", () => {
  it("skips live-blog URLs across feeds and non-article Mothership URLs via shouldSkipUrl", async () => {
    const cna = getRssSource("cna", "singapore");
    const st = getRssSource("st", "singapore");
    const asiaone = getRssSource("asiaone", "singapore");
    const independent = getRssSource("independent", "singapore");
    const mothership = getMothershipSource();

    expect(
      shouldSkipUrl(cna, "https://www.channelnewsasia.com/singapore/ge2025-live-blog-6700001"),
    ).toBe(true);
    expect(
      shouldSkipUrl(cna, "https://www.channelnewsasia.com/singapore/cna-now-breaking-6700002"),
    ).toBe(true);
    expect(
      await rssItemToRecord(
        cna,
        makeRssItem({
          link: "https://www.channelnewsasia.com/singapore/ge2025-LIVE-BLOG-6700001?cid=rss",
        }),
        FETCHED_AT,
      ),
    ).toBeNull();

    expect(
      shouldSkipUrl(st, "https://www.straitstimes.com/singapore/politics/st-live-budget-2027"),
    ).toBe(true);
    expect(
      await rssItemToRecord(
        st,
        makeRssItem({
          link: "https://www.straitstimes.com/singapore/politics/st-live-budget-2027",
        }),
        FETCHED_AT,
      ),
    ).toBeNull();

    expect(shouldSkipUrl(asiaone, "http://www.asiaone.com/singapore/ge-live-blog-updates")).toBe(
      true,
    );
    expect(shouldSkipUrl(independent, "https://theindependent.sg/rally-live-blog-updates")).toBe(
      true,
    );

    // Mothership homepage (with or without trailing slash or query) and non-article / disallowed paths.
    for (const skippedUrl of [
      "https://mothership.sg",
      "https://mothership.sg/",
      "https://mothership.sg/?utm_source=feed",
      "https://mothership.sg/feed/",
      "https://mothership.sg/category/news/",
      "https://mothership.sg/tag/hdb/",
      "https://mothership.sg/author/gawain-pek/",
      "https://mothership.sg/2026/12/hdb-write-off-under-collected-season-parking/fb/",
      "https://mothership.sg/2026/12/hdb-write-off-under-collected-season-parking/amp/",
      "https://mothership.sg/2026/12/ge-results-live-blog/",
      "",
      "mailto:news@mothership.sg",
    ]) {
      expect(shouldSkipUrl(mothership, skippedUrl)).toBe(true);
    }

    expect(
      shouldSkipUrl(
        mothership,
        "https://mothership.sg/2026/12/hdb-write-off-under-collected-season-parking/?utm_source=tg",
      ),
    ).toBe(false);
  });

  it("applies formatRules for Commentary:, CNA Explains:, /lifestyle/, and askST", async () => {
    const cnaSg = getRssSource("cna", "singapore");
    const cnaBiz = getRssSource("cna", "business");
    const stSg = getRssSource("st", "singapore");
    const stBiz = getRssSource("st", "business");

    const cnaSgRecords = await Promise.all(
      parseRssFeed(fixture("cna-singapore.xml")).map((item) =>
        rssItemToRecord(cnaSg, item, FETCHED_AT),
      ),
    );
    expect(cnaSgRecords.filter((r) => r?.format === "lifestyle")).toHaveLength(4);
    expect(cnaSgRecords.filter((r) => r?.format === "commentary")).toHaveLength(1);
    expect(cnaSgRecords.filter((r) => r?.format === "news")).toHaveLength(15);

    const cnaBizRecords = await Promise.all(
      parseRssFeed(fixture("cna-business.xml")).map((item) =>
        rssItemToRecord(cnaBiz, item, FETCHED_AT),
      ),
    );
    expect(cnaBizRecords.filter((r) => r?.format === "commentary")).toHaveLength(2);
    expect(cnaBizRecords.filter((r) => r?.format === "explainer")).toHaveLength(1);

    // Explicit synthetic checks for Commentary:, CNA Explains:, /lifestyle/, and askST.
    const commentaryByTitle = await rssItemToRecord(
      cnaSg,
      makeRssItem({
        title: "Commentary: Why busking in the heartlands matters",
        link: "https://www.channelnewsasia.com/singapore/busking-commentary-6719991",
      }),
      FETCHED_AT,
    );
    expect(commentaryByTitle?.format).toBe("commentary");

    const commentaryByPath = await rssItemToRecord(
      cnaSg,
      makeRssItem({
        title: "There is more at stake than prices in the StarHub-M1 deal",
        link: "https://www.channelnewsasia.com/commentary/starhub-m1-deal-6717291",
      }),
      FETCHED_AT,
    );
    expect(commentaryByPath?.format).toBe("commentary");

    const cnaExplains = await rssItemToRecord(
      cnaSg,
      makeRssItem({
        title: "CNA Explains: Why December started with 35.8°C heat in Singapore",
        link: "https://www.channelnewsasia.com/singapore/december-heat-explained-6719992",
      }),
      FETCHED_AT,
    );
    expect(cnaExplains?.format).toBe("explainer");

    const cnaLifestyle = await rssItemToRecord(
      cnaSg,
      makeRssItem({
        title: "Where to find the best Neapolitan pizza in HDB estates",
        link: "https://www.channelnewsasia.com/lifestyle/dining/hdb-neapolitan-pizza-6716351",
      }),
      FETCHED_AT,
    );
    expect(cnaLifestyle?.format).toBe("lifestyle");

    const askSt = await rssItemToRecord(
      stSg,
      makeRssItem({
        title: "askST: How does the higher CPF Basic Healthcare Sum affect me?",
        link: "https://www.straitstimes.com/singapore/askst-cpf-basic-healthcare-sum",
      }),
      FETCHED_AT,
    );
    expect(askSt?.format).toBe("column");

    const stBizRecords = await Promise.all(
      parseRssFeed(fixture("st-business.xml")).map((item) =>
        rssItemToRecord(stBiz, item, FETCHED_AT),
      ),
    );
    const headstart = stBizRecords.find((r) => r?.title.startsWith("ST Headstart:"));
    expect(headstart?.format).toBe("column");
  });

  it("extracts ST subsections for 3-segment paths and returns null for 2-segment paths", async () => {
    const stSg = getRssSource("st", "singapore");
    const stBiz = getRssSource("st", "business");

    const stBizRecords = (
      await Promise.all(
        parseRssFeed(fixture("st-business.xml")).map((item) =>
          rssItemToRecord(stBiz, item, FETCHED_AT),
        ),
      )
    ).filter((r): r is NewsRecord => r !== null);

    // 29 top-level /business/<slug> items -> null; 5 /business/companies-markets/<slug> -> "companies-markets".
    expect(stBizRecords.filter((r) => r.subsection === null)).toHaveLength(29);
    expect(stBizRecords.filter((r) => r.subsection === "companies-markets")).toHaveLength(5);

    expect(stBizRecords[0]?.url).toBe(
      "https://www.straitstimes.com/business/radiant-world-executive-admits-fabricating-e-mails-from-glencore",
    );
    expect(stBizRecords[0]?.subsection).toBeNull();

    expect(stBizRecords[1]?.url).toBe(
      "https://www.straitstimes.com/business/companies-markets/nvidias-stock-swings-wildly-as-jensen-huang-scrutiny-lingers-over-firm",
    );
    expect(stBizRecords[1]?.subsection).toBe("companies-markets");

    // A trailing slash on a 2-segment ST path must still return null rather than capturing the slug.
    const trailingSlashTwoSegment = await rssItemToRecord(
      stBiz,
      makeRssItem({
        link: "https://www.straitstimes.com/business/radiant-world-executive-admits-fabricating-e-mails/",
      }),
      FETCHED_AT,
    );
    expect(trailingSlashTwoSegment?.subsection).toBeNull();

    const stSgRecords = (
      await Promise.all(
        parseRssFeed(fixture("st-singapore.xml")).map((item) =>
          rssItemToRecord(stSg, item, FETCHED_AT),
        ),
      )
    ).filter((r): r is NewsRecord => r !== null);

    expect(stSgRecords.filter((r) => r.subsection === null)).toHaveLength(21);
    const sgSubsections = new Set(
      stSgRecords.map((r) => r.subsection).filter((sub): sub is string => sub !== null),
    );
    expect([...sgSubsections].sort()).toEqual([
      "community",
      "courts-crime",
      "environment",
      "health",
      "politics",
      "transport",
    ]);
  });

  it("maps empty CNA Business <description> tags to standfirst: '' and extracts CNA & AsiaOne native IDs", async () => {
    const cnaSg = getRssSource("cna", "singapore");
    const cnaBiz = getRssSource("cna", "business");
    const asiaone = getRssSource("asiaone", "singapore");

    const cnaBizRecords = (
      await Promise.all(
        parseRssFeed(fixture("cna-business.xml")).map((item) =>
          rssItemToRecord(cnaBiz, item, FETCHED_AT),
        ),
      )
    ).filter((r): r is NewsRecord => r !== null);

    expect(cnaBizRecords.filter((r) => r.standfirst === "")).toHaveLength(18);
    expect(cnaBizRecords.filter((r) => r.standfirst.length > 0)).toHaveLength(2);
    expect(cnaBizRecords[0]?.standfirst).toBe("");
    expect(cnaBizRecords[0]?.native_id).toBe("6719031");
    for (const record of cnaBizRecords) {
      expect(record.native_id).toMatch(/^\d+$/);
    }

    // Cross-posted StarHub-M1 commentary appears in both CNA Singapore and CNA Business with the same id.
    const cnaSgRecords = await Promise.all(
      parseRssFeed(fixture("cna-singapore.xml")).map((item) =>
        rssItemToRecord(cnaSg, item, FETCHED_AT),
      ),
    );
    const sgCommentary = cnaSgRecords.find((r) => r?.native_id === "6717291");
    const bizCommentary = cnaBizRecords.find((r) => r.native_id === "6717291");
    expect(sgCommentary?.id).toBe(bizCommentary?.id);
    expect(sgCommentary?.sections).toEqual(["singapore"]);
    expect(bizCommentary?.sections).toEqual(["business"]);

    // AsiaOne stores numeric Drupal node IDs in <guid isPermaLink="false">.
    const asiaoneRecords = (
      await Promise.all(
        parseRssFeed(fixture("asiaone-singapore.xml")).map((item) =>
          rssItemToRecord(asiaone, item, FETCHED_AT),
        ),
      )
    ).filter((r): r is NewsRecord => r !== null);
    expect(asiaoneRecords[0]?.native_id).toBe("754742");
    for (const record of asiaoneRecords) {
      expect(record.native_id).toMatch(/^\d+$/);
      expect(record.subsection).toBeNull();
    }
  });

  it("truncates AsiaOne run-on <description> paragraphs to the first sentence", async () => {
    const asiaone = getRssSource("asiaone", "singapore");
    const rawItems = parseRssFeed(fixture("asiaone-singapore.xml"));
    expect(rawItems).toHaveLength(10);

    for (const item of rawItems) {
      const fullCleanedBody = cleanText(item.description);
      const record = await rssItemToRecord(asiaone, item, FETCHED_AT);
      expect(record).not.toBeNull();

      // The feed carries several paragraphs; only the first sentence is kept.
      expect(fullCleanedBody.length).toBeGreaterThan(500);
      expect(record!.standfirst.length).toBeGreaterThan(40);
      expect(record!.standfirst.length).toBeLessThan(400);
      expect(record!.standfirst).toMatch(/[.!?]["'\u2019\u201d)]*$/);
      // No sentence end may be glued to a following capital letter.
      expect(record!.standfirst).not.toMatch(/[a-z][.!?][A-Z]/);
      // The fixture links are http://; the stored URL is always https://.
      expect(item.link.startsWith("http://")).toBe(true);
      expect(record!.url.startsWith("https://www.asiaone.com/")).toBe(true);
    }
  });

  it("truncates Independent full-body <description> to the first sentence and keeps all 12 items", async () => {
    const independent = getRssSource("independent", "singapore");
    const rawItems = parseRssFeed(fixture("independent.xml"));
    expect(rawItems).toHaveLength(12);

    const records: NewsRecord[] = [];
    for (const item of rawItems) {
      const fullCleanedBody = cleanText(item.description);
      const record = await rssItemToRecord(independent, item, FETCHED_AT);
      expect(record).not.toBeNull();

      // Full article body must NEVER be retained in standfirst.
      expect(fullCleanedBody.length).toBeGreaterThan(1500);
      expect(record!.standfirst.length).toBeGreaterThan(40);
      expect(record!.standfirst.length).toBeLessThan(350);
      expect(record!.standfirst.length).toBeLessThan(fullCleanedBody.length / 5);
      expect(fullCleanedBody.startsWith(record!.standfirst)).toBe(true);
      expect(record!.standfirst).not.toContain("/TISG");
      expect(record!.standfirst).not.toContain("Read also:");
      expect(record!.standfirst).not.toContain("Read related");

      records.push(record!);
    }

    expect(records[0]?.standfirst).toBe(
      "SINGAPORE: With her maternity leave ending soon, a Singapore mother of two is starting to think about how her week will change when she goes back to work.",
    );
    expect(records[0]?.subsection).toBe("lifestyle");

    // Non-SG sports item (item 12: Manchester United campaign) is kept under sections: ["singapore"].
    const sportsRecord = records[11]!;
    expect(sportsRecord.sections).toEqual(["singapore"]);
    expect(sportsRecord.subsection).toBe("sports");
    expect(sportsRecord.standfirst).toBe(
      "Football has repeatedly demonstrated that the established balance of power can shift within a single season.",
    );
  });

  it("handles Mothership canonicalUrl/publishedTime overrides, fallbacks, and skip checks", async () => {
    const mothership = getMothershipSource();
    const baseEntry = {
      loc: "https://mothership.sg/2026/12/sample-story/?utm_source=sitemap",
      lastmod: "2026-12-15T15:06:47+08:00",
    };
    const baseHead: HeadMeta = {
      ogTitle: "  Sample   headline &amp; details  ",
      ogDescription: "Standfirst summary.",
      canonicalUrl: null,
      publishedTime: null,
    };

    // Fallback to canonicalised entry.loc and entry.lastmod when headMeta fields are null.
    const fallbackRecord = await mothershipEntryToRecord(
      mothership,
      baseEntry,
      baseHead,
      FETCHED_AT,
    );
    expect(fallbackRecord).not.toBeNull();
    assertValidSchemaRecord(fallbackRecord!);
    expect(fallbackRecord?.url).toBe("https://mothership.sg/2026/12/sample-story/");
    expect(fallbackRecord?.published_at).toBe("2026-12-15T07:06:47Z");

    // Prefer headMeta.canonicalUrl and headMeta.publishedTime when present.
    const overriddenRecord = await mothershipEntryToRecord(
      mothership,
      baseEntry,
      {
        ...baseHead,
        canonicalUrl: "https://mothership.sg/2026/12/canonical-story/?ref=canonical#top",
        publishedTime: "2026-12-15T14:00:00+08:00",
      },
      FETCHED_AT,
    );
    expect(overriddenRecord).not.toBeNull();
    assertValidSchemaRecord(overriddenRecord!);
    expect(overriddenRecord?.url).toBe("https://mothership.sg/2026/12/canonical-story/");
    expect(overriddenRecord?.published_at).toBe("2026-12-15T06:00:00Z");

    // Skip when headMeta.canonicalUrl resolves to a skipped URL (e.g. homepage or /amp/).
    expect(
      await mothershipEntryToRecord(
        mothership,
        baseEntry,
        { ...baseHead, canonicalUrl: "https://mothership.sg/" },
        FETCHED_AT,
      ),
    ).toBeNull();
    expect(
      await mothershipEntryToRecord(
        mothership,
        baseEntry,
        { ...baseHead, canonicalUrl: "https://mothership.sg/2026/12/sample-story/amp/" },
        FETCHED_AT,
      ),
    ).toBeNull();

    // Missing title or invalid URL returns null.
    expect(
      await mothershipEntryToRecord(
        mothership,
        baseEntry,
        { ...baseHead, ogTitle: "   " },
        FETCHED_AT,
      ),
    ).toBeNull();
    expect(
      await rssItemToRecord(
        getRssSource("cna", "singapore"),
        makeRssItem({ title: "<b>   </b>" }),
        FETCHED_AT,
      ),
    ).toBeNull();
    expect(
      await rssItemToRecord(
        getRssSource("cna", "singapore"),
        makeRssItem({ link: "   " }),
        FETCHED_AT,
      ),
    ).toBeNull();
  });
});
