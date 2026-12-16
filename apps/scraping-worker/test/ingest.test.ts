import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NEWS_SOURCES } from "@overprint/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkMissingDataAndAlert } from "../src/alerts.js";
import type { Env } from "../src/env.js";
import { ingestAllFeeds, toWholeSecondIso, type FetchFn } from "../src/ingest.js";
import { buildUserAgent, canonicaliseUrl } from "../src/normalise.js";
import { parseRssFeed } from "../src/parsers/rss.js";
import { parseSitemap } from "../src/parsers/sitemap.js";
import { SOURCES, shouldSkipUrl } from "../src/sources.js";
import { createTestD1, type TestD1Database } from "./d1-helper.js";

const HOUR_MS = 3_600_000;
const T0 = new Date("2026-12-16T01:00:00Z");
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const WEBHOOK_URL = "https://hooks.example.test/alert";

function fixture(filename: string): string {
  return readFileSync(
    fileURLToPath(new URL(`./fixtures/${filename}`, import.meta.url).href),
    "utf8",
  );
}

const FEED_FIXTURES: Readonly<Record<string, string>> = {
  "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=10416":
    fixture("cna-singapore.xml"),
  "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=6936":
    fixture("cna-business.xml"),
  "https://www.straitstimes.com/news/singapore/rss.xml": fixture("st-singapore.xml"),
  "https://www.straitstimes.com/news/business/rss.xml": fixture("st-business.xml"),
  "https://www.asiaone.com/rss-feed/2": fixture("asiaone-singapore.xml"),
  "https://theindependent.sg/feed.xml": fixture("independent.xml"),
  "https://mothership.sg/feed/": fixture("mothership-sitemap.xml"),
};
const ARTICLE_HEAD_HTML = fixture("mothership-article-head.html");

const CNA_SINGAPORE_URL =
  "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=10416";
const CNA_BUSINESS_URL =
  "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=6936";
const ST_BUSINESS_URL = "https://www.straitstimes.com/news/business/rss.xml";
const MOTHERSHIP_FEED_URL = "https://mothership.sg/feed/";

const mothershipSource = SOURCES.find((source) => source.id === "mothership")!;
const MOTHERSHIP_ARTICLE_URLS = parseSitemap(FEED_FIXTURES[MOTHERSHIP_FEED_URL]!)
  .map((entry) => entry.loc)
  .filter((loc) => !shouldSkipUrl(mothershipSource, loc));

type Responder = (url: string, init?: RequestInit) => Response | Promise<Response>;

interface MockFetch {
  fetchFn: FetchFn;
  calls: { url: string; init: RequestInit | undefined }[];
  urls(): string[];
}

/** Serves the saved fixtures; `overrides` replace the response for an exact URL. */
function createMockFetch(overrides: Readonly<Record<string, Responder>> = {}): MockFetch {
  const calls: MockFetch["calls"] = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    const override = overrides[url];
    if (override !== undefined) {
      return override(url, init);
    }
    const feed = FEED_FIXTURES[url];
    if (feed !== undefined) {
      return new Response(feed, { status: 200 });
    }
    if (MOTHERSHIP_ARTICLE_URLS.includes(url)) {
      return new Response(ARTICLE_HEAD_HTML, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchFn, calls, urls: () => calls.map((call) => call.url) };
}

function rssWithItems(items: { title: string; link: string; description: string }[]): string {
  const body = items
    .map(
      (item) =>
        `<item><title>${item.title}</title><link>${item.link}</link>` +
        `<description>${item.description}</description>` +
        `<pubDate>Wed, 16 Dec 2026 08:00:00 +0800</pubDate></item>`,
    )
    .join("");
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${body}</channel></rss>`;
}

function at(offsetHours: number): () => Date {
  return () => new Date(T0.getTime() + offsetHours * HOUR_MS);
}

type RecordRow = Record<string, unknown>;

async function allRows(db: D1Database): Promise<RecordRow[]> {
  const result = await db.prepare("SELECT * FROM records ORDER BY id").all<RecordRow>();
  return result.results;
}

async function rowByUrl(db: D1Database, url: string): Promise<RecordRow> {
  const row = await db
    .prepare("SELECT * FROM records WHERE url = ?")
    .bind(canonicaliseUrl(url))
    .first<RecordRow>();
  if (row === null) {
    throw new Error(`No record for ${url}`);
  }
  return row;
}

describe("ingestAllFeeds", () => {
  let db: TestD1Database;
  let env: Env;

  beforeEach(() => {
    db = createTestD1();
    env = { DB: db, USER_AGENT_CONTACT: "ops@example.test" };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  it("ingests all seven feeds and stores records for all five sources", async () => {
    const mock = createMockFetch();

    const summary = await ingestAllFeeds(env, { fetchFn: mock.fetchFn, now: at(0) });

    expect(summary.startedAt).toBe("2026-12-16T01:00:00Z");
    expect(summary.feeds).toHaveLength(7);
    expect(summary.feeds.every((feed) => feed.ok)).toBe(true);
    expect(summary.totals.errors).toBe(0);
    expect(summary.totals.unchanged).toBe(0);
    expect(summary.totals.inserted).toBeGreaterThan(100);
    // The saved CNA Singapore and CNA Business feeds share exactly one article.
    expect(summary.totals.sectionsMerged).toBe(1);
    const merged = await db
      .prepare("SELECT sections FROM records WHERE sections LIKE '%business%' AND source = 'cna'")
      .all<{ sections: string }>();
    expect(merged.results.filter((row) => row.sections === '["singapore","business"]')).toHaveLength(
      1,
    );

    const rows = await allRows(db);
    expect(rows).toHaveLength(summary.totals.inserted);
    expect(new Set(rows.map((row) => row["source"]))).toEqual(new Set(NEWS_SOURCES));

    const mothershipRows = rows.filter((row) => row["source"] === "mothership");
    expect(mothershipRows).toHaveLength(MOTHERSHIP_ARTICLE_URLS.length);
    expect(MOTHERSHIP_ARTICLE_URLS).toHaveLength(10);
    const mothershipFeed = summary.feeds.find((feed) => feed.source === "mothership");
    expect(mothershipFeed).toMatchObject({ inserted: 10, skipped: 1, errors: 0 });

    for (const row of rows) {
      expect(row["updated_at"]).toBe(row["fetched_at"]);
      expect(row["fetched_at"]).toBe("2026-12-16T01:00:00Z");
      expect(row["schema_version"]).toBe(1);
      expect(JSON.parse(row["sections"] as string)).toBeInstanceOf(Array);
      expect(row["fetched_at"]).toMatch(ISO_PATTERN);
    }

    // One request per feed plus one `<head>` request per new Mothership article; all send the UA.
    expect(mock.calls).toHaveLength(7 + MOTHERSHIP_ARTICLE_URLS.length);
    for (const call of mock.calls) {
      expect(new Headers(call.init?.headers).get("User-Agent")).toBe(
        buildUserAgent("ops@example.test"),
      );
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("is idempotent: no row changes and no Mothership head requests on the second run", async () => {
    await ingestAllFeeds(env, { fetchFn: createMockFetch().fetchFn, now: at(0) });
    const before = await allRows(db);

    const second = createMockFetch();
    const summary = await ingestAllFeeds(env, { fetchFn: second.fetchFn, now: at(1) });

    expect(summary.totals.inserted).toBe(0);
    expect(summary.totals.sectionsMerged).toBe(0);
    expect(summary.totals.errors).toBe(0);
    // Every stored record is seen again; the shared CNA article is seen in both CNA feeds.
    expect(summary.totals.unchanged).toBe(before.length + 1);
    expect(await allRows(db)).toEqual(before);

    // Only the seven feed requests; no `<head>` request for URLs already stored in D1.
    expect(second.urls().sort()).toEqual(Object.keys(FEED_FIXTURES).sort());
    expect(second.urls().some((url) => MOTHERSHIP_ARTICLE_URLS.includes(url))).toBe(false);
  });

  it("fetches `<head>` only for new Mothership URLs and caps new head requests per run", async () => {
    const first = createMockFetch();
    await ingestAllFeeds(env, { fetchFn: first.fetchFn, now: at(0), maxHeadFetches: 4 });
    const articleCalls = first.urls().filter((url) => MOTHERSHIP_ARTICLE_URLS.includes(url));
    expect(articleCalls).toEqual(MOTHERSHIP_ARTICLE_URLS.slice(0, 4));

    const second = createMockFetch();
    const summary = await ingestAllFeeds(env, {
      fetchFn: second.fetchFn,
      now: at(1),
      maxHeadFetches: 20,
    });
    expect(second.urls().filter((url) => MOTHERSHIP_ARTICLE_URLS.includes(url))).toEqual(
      MOTHERSHIP_ARTICLE_URLS.slice(4),
    );
    expect(summary.feeds.find((feed) => feed.source === "mothership")).toMatchObject({
      inserted: 6,
      unchanged: 4,
    });
  });

  it("merges sections across feeds, keeps first-seen text, and only bumps updated_at on a merge", async () => {
    const shared = parseRssFeed(FEED_FIXTURES[CNA_SINGAPORE_URL]!)[0]!;
    const sharedBusinessFeed = rssWithItems([
      {
        title: "A different business headline",
        link: shared.link,
        description: "A different business standfirst.",
      },
    ]);

    // Run 1: the article is only in the Singapore feed.
    await ingestAllFeeds(env, {
      fetchFn: createMockFetch({
        [CNA_BUSINESS_URL]: () => new Response(rssWithItems([]), { status: 200 }),
      }).fetchFn,
      now: at(0),
    });
    const first = await rowByUrl(db, shared.link);
    expect(JSON.parse(first["sections"] as string)).toEqual(["singapore"]);

    // Run 2, one hour later: it also appears in the Business feed.
    const secondSummary = await ingestAllFeeds(env, {
      fetchFn: createMockFetch({
        [CNA_BUSINESS_URL]: () => new Response(sharedBusinessFeed, { status: 200 }),
      }).fetchFn,
      now: at(1),
    });
    const merged = await rowByUrl(db, shared.link);
    expect(secondSummary.totals.sectionsMerged).toBe(1);
    expect(JSON.parse(merged["sections"] as string)).toEqual(["singapore", "business"]);
    expect(merged["title"]).toBe(first["title"]);
    expect(merged["standfirst"]).toBe(first["standfirst"]);
    expect(merged["title"]).not.toBe("A different business headline");
    expect(merged["fetched_at"]).toBe("2026-12-16T01:00:00Z");
    expect(merged["updated_at"]).toBe("2026-12-16T02:00:00Z");

    // Run 3: same data again, so nothing changes and updated_at stays.
    const thirdSummary = await ingestAllFeeds(env, {
      fetchFn: createMockFetch({
        [CNA_BUSINESS_URL]: () => new Response(sharedBusinessFeed, { status: 200 }),
      }).fetchFn,
      now: at(2),
    });
    expect(thirdSummary.totals.sectionsMerged).toBe(0);
    expect(await rowByUrl(db, shared.link)).toEqual(merged);
  });

  it("merges sections in a single run when both CNA feeds carry the same new article", async () => {
    const shared = parseRssFeed(FEED_FIXTURES[CNA_SINGAPORE_URL]!)[0]!;
    const summary = await ingestAllFeeds(env, {
      fetchFn: createMockFetch({
        [CNA_BUSINESS_URL]: () =>
          new Response(
            rssWithItems([{ title: "Other title", link: shared.link, description: "Other." }]),
            { status: 200 },
          ),
      }).fetchFn,
      now: at(0),
    });

    const row = await rowByUrl(db, shared.link);
    expect(JSON.parse(row["sections"] as string)).toEqual(["singapore", "business"]);
    expect(row["title"]).not.toBe("Other title");
    expect(row["updated_at"]).toBe("2026-12-16T01:00:00Z");
    const businessFeed = summary.feeds.find((feed) => feed.url === CNA_BUSINESS_URL);
    expect(businessFeed).toMatchObject({ inserted: 0, sectionsMerged: 1 });
  });

  it("isolates feed failures: a 500 and a network error never stop the other feeds", async () => {
    const mock = createMockFetch({
      [CNA_SINGAPORE_URL]: () => new Response("boom", { status: 500 }),
      [ST_BUSINESS_URL]: () => {
        throw new TypeError("network down");
      },
    });

    const summary = await ingestAllFeeds(env, { fetchFn: mock.fetchFn, now: at(0) });

    const failed = summary.feeds.filter((feed) => !feed.ok);
    expect(failed.map((feed) => feed.url).sort()).toEqual(
      [CNA_SINGAPORE_URL, ST_BUSINESS_URL].sort(),
    );
    expect(failed.find((feed) => feed.url === CNA_SINGAPORE_URL)?.error).toContain("HTTP 500");
    expect(failed.find((feed) => feed.url === ST_BUSINESS_URL)?.error).toBe("network down");
    expect(summary.totals.errors).toBe(2);
    expect(summary.feeds.filter((feed) => feed.ok)).toHaveLength(5);

    const rows = await allRows(db);
    expect(new Set(rows.map((row) => row["source"]))).toEqual(new Set(NEWS_SOURCES));
    expect(rows).toHaveLength(summary.totals.inserted);
  });

  it("isolates a failing Mothership sitemap and failing article heads", async () => {
    const sitemapDown = await ingestAllFeeds(env, {
      fetchFn: createMockFetch({
        [MOTHERSHIP_FEED_URL]: () => new Response("", { status: 503 }),
      }).fetchFn,
      now: at(0),
    });
    expect(sitemapDown.feeds.filter((feed) => !feed.ok).map((feed) => feed.source)).toEqual([
      "mothership",
    ]);
    expect(sitemapDown.totals.inserted).toBeGreaterThan(0);

    const [badUrl, throwingUrl] = MOTHERSHIP_ARTICLE_URLS;
    const partial = await ingestAllFeeds(env, {
      fetchFn: createMockFetch({
        [badUrl!]: () => new Response("", { status: 500 }),
        [throwingUrl!]: () => {
          throw new Error("timeout");
        },
      }).fetchFn,
      now: at(1),
    });
    const mothership = partial.feeds.find((feed) => feed.source === "mothership");
    expect(mothership).toMatchObject({ ok: true, inserted: 8, errors: 2 });
  });
});

describe("checkMissingDataAndAlert", () => {
  let db: TestD1Database;
  let env: Env;

  beforeEach(async () => {
    db = createTestD1();
    env = { DB: db, ALERT_WEBHOOK_URL: WEBHOOK_URL };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await ingestAllFeeds(env, { fetchFn: createMockFetch().fetchFn, now: at(0) });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  it("does not alert when all five sources have recent inserts", async () => {
    const webhook = createMockFetch();

    const result = await checkMissingDataAndAlert(env, { fetchFn: webhook.fetchFn, now: at(5) });

    expect(result).toEqual({
      checkedAt: "2026-12-16T06:00:00Z",
      missingSources: [],
      webhookSent: false,
    });
    expect(webhook.calls).toHaveLength(0);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("treats a row fetched exactly at the window start as present", async () => {
    const webhook = createMockFetch();
    const result = await checkMissingDataAndAlert(env, { fetchFn: webhook.fetchFn, now: at(6) });
    expect(result.missingSources).toEqual([]);
    expect(webhook.calls).toHaveLength(0);
  });

  it("posts a JSON webhook for 6h sources but not for the 12h Independent source", async () => {
    const webhook = createMockFetch({
      [WEBHOOK_URL]: () => new Response("ok", { status: 200 }),
    });

    // 7 hours after the last insert: 6h windows are empty, the Independent 12h window is not.
    const result = await checkMissingDataAndAlert(env, { fetchFn: webhook.fetchFn, now: at(7) });

    expect(result.missingSources).toEqual(["cna", "st", "asiaone", "mothership"]);
    expect(result.webhookSent).toBe(true);
    expect(webhook.calls).toHaveLength(1);
    const call = webhook.calls[0]!;
    expect(call.url).toBe(WEBHOOK_URL);
    expect(call.init?.method).toBe("POST");
    expect(new Headers(call.init?.headers).get("Content-Type")).toBe("application/json");
    const payload = JSON.parse(call.init?.body as string) as Record<string, unknown>;
    expect(payload).toEqual({
      text: expect.stringContaining("cna (last 6h)") as string,
      missingSources: ["cna", "st", "asiaone", "mothership"],
      checkedAt: "2026-12-16T08:00:00Z",
    });
    expect(payload["text"]).not.toContain("independent");
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("includes the Independent once its 12h window is empty", async () => {
    const webhook = createMockFetch({ [WEBHOOK_URL]: () => new Response("ok") });

    const result = await checkMissingDataAndAlert(env, {
      fetchFn: webhook.fetchFn,
      now: () => new Date(T0.getTime() + 12 * HOUR_MS + 1000),
    });

    expect(result.missingSources).toEqual(["cna", "st", "asiaone", "independent", "mothership"]);
    const payload = JSON.parse(webhook.calls[0]!.init?.body as string) as {
      text: string;
    };
    expect(payload.text).toContain("independent (last 12h)");
  });

  it("alerts for every source on an empty database", async () => {
    await db.exec("DELETE FROM records");
    const webhook = createMockFetch({ [WEBHOOK_URL]: () => new Response("ok") });
    const result = await checkMissingDataAndAlert(env, { fetchFn: webhook.fetchFn, now: at(1) });
    expect(result.missingSources).toEqual(["cna", "st", "asiaone", "independent", "mothership"]);
  });

  it("logs a warning and sends nothing when ALERT_WEBHOOK_URL is unset or blank", async () => {
    for (const url of [undefined, "", "   "]) {
      const webhook = createMockFetch();
      const result = await checkMissingDataAndAlert(
        url === undefined ? { DB: db } : { DB: db, ALERT_WEBHOOK_URL: url },
        { fetchFn: webhook.fetchFn, now: at(7) },
      );
      expect(result.missingSources).toHaveLength(4);
      expect(result.webhookSent).toBe(false);
      expect(webhook.calls).toHaveLength(0);
    }
    expect(console.warn).toHaveBeenCalledTimes(3);
    const logged = JSON.parse(vi.mocked(console.warn).mock.calls[0]![0] as string) as Record<
      string,
      unknown
    >;
    expect(logged).toMatchObject({
      level: "warn",
      event: "alert.missing-data",
      missingSources: ["cna", "st", "asiaone", "mothership"],
    });
  });

  it("does not throw when the webhook answers with an error or the network fails", async () => {
    const failing = createMockFetch({ [WEBHOOK_URL]: () => new Response("x", { status: 500 }) });
    await expect(
      checkMissingDataAndAlert(env, { fetchFn: failing.fetchFn, now: at(7) }),
    ).resolves.toMatchObject({ webhookSent: false });

    const throwing = createMockFetch({
      [WEBHOOK_URL]: () => {
        throw new TypeError("network down");
      },
    });
    await expect(
      checkMissingDataAndAlert(env, { fetchFn: throwing.fetchFn, now: at(7) }),
    ).resolves.toMatchObject({ webhookSent: false });
    expect(console.error).toHaveBeenCalledTimes(2);
  });
});

describe("toWholeSecondIso", () => {
  it("never emits milliseconds, so string comparison stays consistent", () => {
    expect(toWholeSecondIso(new Date("2026-12-16T01:00:00.000Z"))).toBe("2026-12-16T01:00:00Z");
    expect(toWholeSecondIso(new Date("2026-12-16T01:00:00.999Z"))).toBe("2026-12-16T01:00:00Z");
  });
});
