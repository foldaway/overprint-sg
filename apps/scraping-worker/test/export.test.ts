import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NEWS_SOURCES, RECORD_SCHEMA_VERSION, type NewsRecord } from "@overprint/schema";
import Ajv2020 from "ajv/dist/2020.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.js";
import {
  computeSgtDayWindow,
  timingSafeEqual,
  type ExportResponseBody,
} from "../src/export.js";
import worker from "../src/index.js";
import { ingestAllFeeds, type FetchFn } from "../src/ingest.js";
import { parseRssFeed } from "../src/parsers/rss.js";
import { parseSitemap } from "../src/parsers/sitemap.js";
import { SOURCES, shouldSkipUrl } from "../src/sources.js";
import { createTestD1, type TestD1Database } from "./d1-helper.js";

const TEST_TOKEN = "overprint-test-export-token-2026";
const EXPORT_BASE_URL = "https://scraper.overprint.sg/export";

const schemaPath = fileURLToPath(
  new URL("../../../packages/schema/record.schema.json", import.meta.url).href,
);
const recordSchema = JSON.parse(readFileSync(schemaPath, "utf8")) as Record<string, unknown>;
const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateRecord = ajv.compile(recordSchema);

function assertValidSchemaRecord(record: unknown): asserts record is NewsRecord {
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

const CNA_SINGAPORE_URL =
  "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=10416";
const CNA_BUSINESS_URL =
  "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=6936";
const MOTHERSHIP_FEED_URL = "https://mothership.sg/feed/";

const FEED_FIXTURES: Readonly<Record<string, string>> = {
  [CNA_SINGAPORE_URL]: fixture("cna-singapore.xml"),
  [CNA_BUSINESS_URL]: fixture("cna-business.xml"),
  "https://www.straitstimes.com/news/singapore/rss.xml": fixture("st-singapore.xml"),
  "https://www.straitstimes.com/news/business/rss.xml": fixture("st-business.xml"),
  "https://www.asiaone.com/rss-feed/2": fixture("asiaone-singapore.xml"),
  "https://theindependent.sg/feed.xml": fixture("independent.xml"),
  [MOTHERSHIP_FEED_URL]: fixture("mothership-sitemap.xml"),
};
const ARTICLE_HEAD_HTML = fixture("mothership-article-head.html");

const mothershipSource = SOURCES.find((source) => source.id === "mothership")!;
const MOTHERSHIP_ARTICLE_URLS = parseSitemap(FEED_FIXTURES[MOTHERSHIP_FEED_URL]!)
  .map((entry) => entry.loc)
  .filter((loc) => !shouldSkipUrl(mothershipSource, loc));

type Responder = (url: string, init?: RequestInit) => Response | Promise<Response>;

function createMockFetch(overrides: Readonly<Record<string, Responder>> = {}): FetchFn {
  return async (url, init) => {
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
}

function rssWithItems(items: { title: string; link: string; description: string }[]): string {
  const body = items
    .map(
      (item) =>
        `<item><title>${item.title}</title><link>${item.link}</link>` +
        `<description>${item.description}</description>` +
        `<pubDate>Sun, 14 Dec 2026 10:00:00 +0800</pubDate></item>`,
    )
    .join("");
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${body}</channel></rss>`;
}

class NoopSpan implements Span {
  get isTraced(): boolean {
    return false;
  }
  spanContext(): TracingSpanContext {
    return { traceId: "", spanId: "", traceFlags: 0 };
  }
  setAttribute(): this {
    return this;
  }
  setAttributes(): this {
    return this;
  }
  recordException(): void {}
  updateName(): this {
    return this;
  }
  setStatus(): this {
    return this;
  }
  end(): void {}
  addLink(): this {
    return this;
  }
  addLinks(): this {
    return this;
  }
}

function createStubExecutionContext(): ExecutionContext {
  const noopSpan = new NoopSpan();
  return {
    waitUntil() {},
    passThroughOnException() {},
    exports: {},
    props: undefined,
    mapVirtualHost() {
      return "";
    },
    tracing: {
      enterSpan(_name, callback, ...args) {
        return callback(noopSpan, ...args);
      },
      startActiveSpan(_name, callback, ...args) {
        return callback(noopSpan, ...args);
      },
      startSpan() {
        return noopSpan;
      },
      getActiveSpan() {
        return undefined;
      },
      withActiveSpan(_span, callback, ...args) {
        return callback(...args);
      },
      Span: NoopSpan,
    },
    abort() {},
  };
}

interface SeedRowInput {
  id: string;
  native_id?: string | null;
  source?: NewsRecord["source"];
  sections?: string[];
  subsection?: string | null;
  format?: NewsRecord["format"];
  url?: string;
  title?: string;
  standfirst?: string;
  published_at?: string | null;
  fetched_at: string;
  updated_at: string;
  schema_version?: number;
}

async function insertSeedRow(db: D1Database, input: SeedRowInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO records (
        id, native_id, source, sections, subsection, format,
        url, title, standfirst, published_at, fetched_at, updated_at, schema_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.id,
      input.native_id ?? null,
      input.source ?? "cna",
      JSON.stringify(input.sections ?? ["singapore"]),
      input.subsection ?? null,
      input.format ?? "news",
      input.url ?? `https://www.channelnewsasia.com/singapore/story-${input.id}`,
      input.title ?? `Headline for ${input.id}`,
      input.standfirst ?? `Standfirst for ${input.id}`,
      input.published_at === undefined ? input.fetched_at : input.published_at,
      input.fetched_at,
      input.updated_at,
      input.schema_version ?? RECORD_SCHEMA_VERSION,
    )
    .run();
}

describe("GET /export", () => {
  let db: TestD1Database;
  let env: Env;
  let ctx: ExecutionContext;

  beforeEach(() => {
    db = createTestD1();
    env = { DB: db, EXPORT_TOKEN: TEST_TOKEN };
    ctx = createStubExecutionContext();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  it("returns HTTP 500 JSON when EXPORT_TOKEN is unset, empty, or whitespace-only", async () => {
    for (const token of [undefined, "", "   "]) {
      const testEnv: Env = token === undefined ? { DB: db } : { DB: db, EXPORT_TOKEN: token };
      const response = await worker.fetch(
        new Request(`${EXPORT_BASE_URL}?date=2026-12-16`, {
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        }),
        testEnv,
        ctx,
      );

      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("application/json");
      await expect(response.json()).resolves.toEqual({
        error: "Export token is not configured",
      });
    }
  });

  it("returns HTTP 401 with WWW-Authenticate: Bearer when Authorization is missing, malformed, wrong scheme, or wrong token", async () => {
    const invalidHeaders: (Record<string, string> | undefined)[] = [
      undefined,
      {},
      { Authorization: "" },
      { Authorization: "Basic dXNlcjpwYXNz" },
      { Authorization: `Token ${TEST_TOKEN}` },
      { Authorization: "Bearer" },
      { Authorization: "Bearer " },
      { Authorization: "Bearer    " },
      { Authorization: `Bearer  ${TEST_TOKEN}` },
      { Authorization: "Bearer wrong-token" },
      { Authorization: "Bearer overprint-test-export-token-2027" },
      { Authorization: `Bearer ${TEST_TOKEN.toUpperCase()}` },
    ];

    for (const headers of invalidHeaders) {
      const response = await worker.fetch(
        new Request(`${EXPORT_BASE_URL}?date=2026-12-16`, { headers }),
        env,
        ctx,
      );

      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
      expect(response.headers.get("content-type")).toContain("application/json");
      await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    }

    // Lowercase "bearer" scheme prefix with exact token succeeds per RFC 9110.
    const lowercaseSchemeResponse = await worker.fetch(
      new Request(`${EXPORT_BASE_URL}?date=2026-12-16`, {
        headers: { Authorization: `bearer ${TEST_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(lowercaseSchemeResponse.status).toBe(200);
  });

  it("returns HTTP 405 with Allow: GET when POST /export?date=2026-12-16 or other non-GET methods are called", async () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const response = await worker.fetch(
        new Request(`${EXPORT_BASE_URL}?date=2026-12-16`, {
          method,
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        }),
        env,
        ctx,
      );

      expect(response.status).toBe(405);
      expect(response.headers.get("Allow")).toBe("GET");
      expect(response.headers.get("content-type")).toContain("application/json");
      await expect(response.json()).resolves.toEqual({ error: "Method Not Allowed" });
    }
  });

  it("returns HTTP 400 when date is missing, malformed, or an invalid calendar date", async () => {
    const invalidUrls = [
      EXPORT_BASE_URL,
      `${EXPORT_BASE_URL}?date=`,
      `${EXPORT_BASE_URL}?date=2026/12/16`,
      `${EXPORT_BASE_URL}?date=2026-1-5`,
      `${EXPORT_BASE_URL}?date=16-12-2026`,
      `${EXPORT_BASE_URL}?date=2026-12-16T00:00:00Z`,
      `${EXPORT_BASE_URL}?date=not-a-date`,
      `${EXPORT_BASE_URL}?date=2026-02-30`,
      `${EXPORT_BASE_URL}?date=2026-02-29`,
      `${EXPORT_BASE_URL}?date=2026-04-31`,
      `${EXPORT_BASE_URL}?date=2026-13-01`,
      `${EXPORT_BASE_URL}?date=2026-00-10`,
      `${EXPORT_BASE_URL}?date=2026-12-00`,
      `${EXPORT_BASE_URL}?date=2026-12-16&date=2026-12-17`,
    ];

    for (const url of invalidUrls) {
      const response = await worker.fetch(
        new Request(url, {
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        }),
        env,
        ctx,
      );

      expect(response.status).toBe(400);
      expect(response.headers.get("content-type")).toContain("application/json");
      const payload = (await response.json()) as { error: string };
      expect(payload.error).toEqual(expect.any(String));
    }

    // Valid leap-year date 2024-02-29 is accepted.
    const leapResponse = await worker.fetch(
      new Request(`${EXPORT_BASE_URL}?date=2024-02-29`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(leapResponse.status).toBe(200);
    await expect(leapResponse.json()).resolves.toEqual({
      date: "2024-02-29",
      count: 0,
      records: [],
    });
  });

  it("enforces exact SGT (+08:00) midnight boundaries for date=2026-12-16 and orders deterministically", async () => {
    expect(computeSgtDayWindow("2026-12-16")).toEqual({
      startUtc: "2026-12-15T16:00:00Z",
      endUtc: "2026-12-16T16:00:00Z",
    });

    const idBeforeStart = "1111111111111111111111111111111111111111";
    const idAtStart = "2222222222222222222222222222222222222222";
    const idBeforeEnd = "3333333333333333333333333333333333333333";
    const idAtEnd = "4444444444444444444444444444444444444444";

    // 23:59:59 SGT Dec 15 -> EXCLUDED
    await insertSeedRow(db, {
      id: idBeforeStart,
      fetched_at: "2026-12-15T15:59:59Z",
      updated_at: "2026-12-15T15:59:59Z",
    });
    // 00:00:00 SGT Dec 16 -> INCLUDED
    await insertSeedRow(db, {
      id: idAtStart,
      published_at: null,
      fetched_at: "2026-12-15T16:00:00Z",
      updated_at: "2026-12-15T16:00:00Z",
    });
    // 23:59:59 SGT Dec 16 -> INCLUDED
    await insertSeedRow(db, {
      id: idBeforeEnd,
      published_at: "2026-12-16T15:00:00Z",
      fetched_at: "2026-12-16T15:59:59Z",
      updated_at: "2026-12-16T15:59:59Z",
    });
    // 00:00:00 SGT Dec 17 -> EXCLUDED
    await insertSeedRow(db, {
      id: idAtEnd,
      fetched_at: "2026-12-16T16:00:00Z",
      updated_at: "2026-12-16T16:00:00Z",
    });

    const response = await worker.fetch(
      new Request(`${EXPORT_BASE_URL}?date=2026-12-16`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      }),
      env,
      ctx,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = (await response.json()) as ExportResponseBody;

    expect(body.date).toBe("2026-12-16");
    expect(body.count).toBe(2);
    expect(body.records.map((record) => record.id)).toEqual([idAtStart, idBeforeEnd]);
    for (const record of body.records) {
      expect("updated_at" in record).toBe(false);
      assertValidSchemaRecord(record);
    }
  });

  it("orders records by COALESCE(published_at, fetched_at) ASC, id ASC", async () => {
    const idTieB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const idTieA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const idNullPub = "cccccccccccccccccccccccccccccccccccccccc";

    await insertSeedRow(db, {
      id: idTieB,
      published_at: "2026-12-16T02:00:00Z",
      fetched_at: "2026-12-16T03:00:00Z",
      updated_at: "2026-12-16T03:00:00Z",
    });
    await insertSeedRow(db, {
      id: idTieA,
      published_at: "2026-12-16T02:00:00Z",
      fetched_at: "2026-12-16T04:00:00Z",
      updated_at: "2026-12-16T04:00:00Z",
    });
    // No published_at -> falls back to fetched_at (01:00:00Z), sorting before 02:00:00Z.
    await insertSeedRow(db, {
      id: idNullPub,
      published_at: null,
      fetched_at: "2026-12-16T01:00:00Z",
      updated_at: "2026-12-16T05:00:00Z",
    });

    const response = await worker.fetch(
      new Request(`${EXPORT_BASE_URL}?date=2026-12-16`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as ExportResponseBody;
    expect(body.records.map((record) => record.id)).toEqual([idNullPub, idTieA, idTieB]);
  });

  it("exports a record originally fetched on 2026-12-14 when a sections[] merge bumps updated_at on 2026-12-16", async () => {
    const sharedArticle = parseRssFeed(FEED_FIXTURES[CNA_SINGAPORE_URL]!)[0]!;
    const emptyFeed = rssWithItems([]);
    const sgSingleItemFeed = rssWithItems([
      {
        title: sharedArticle.title,
        link: sharedArticle.link,
        description: sharedArticle.description ?? "",
      },
    ]);
    const bizCrossPostFeed = rssWithItems([
      {
        title: "Updated business title that must not overwrite first-seen title",
        link: sharedArticle.link,
        description: "Updated business standfirst.",
      },
    ]);

    const silenceOtherFeeds: Readonly<Record<string, Responder>> = {
      "https://www.straitstimes.com/news/singapore/rss.xml": () => new Response(emptyFeed),
      "https://www.straitstimes.com/news/business/rss.xml": () => new Response(emptyFeed),
      "https://www.asiaone.com/rss-feed/2": () => new Response(emptyFeed),
      "https://theindependent.sg/feed.xml": () => new Response(emptyFeed),
      [MOTHERSHIP_FEED_URL]: () =>
        new Response('<?xml version="1.0"?><urlset></urlset>', { status: 200 }),
    };

    // 14 Dec 2026: first seen in CNA Singapore only -> fetched_at = updated_at = 2026-12-14T03:00:00Z.
    const day1Summary = await ingestAllFeeds(env, {
      fetchFn: createMockFetch({
        ...silenceOtherFeeds,
        [CNA_SINGAPORE_URL]: () => new Response(sgSingleItemFeed),
        [CNA_BUSINESS_URL]: () => new Response(emptyFeed),
      }),
      now: () => new Date("2026-12-14T03:00:00Z"),
    });
    expect(day1Summary.totals).toMatchObject({ inserted: 1, sectionsMerged: 0 });

    // 16 Dec 2026: cross-posted into CNA Business -> sections grows to ["singapore", "business"]
    // and updated_at bumps to 2026-12-16T10:00:00Z while fetched_at stays in 2026-12-14.
    const day3Summary = await ingestAllFeeds(env, {
      fetchFn: createMockFetch({
        ...silenceOtherFeeds,
        [CNA_SINGAPORE_URL]: () => new Response(sgSingleItemFeed),
        [CNA_BUSINESS_URL]: () => new Response(bizCrossPostFeed),
      }),
      now: () => new Date("2026-12-16T10:00:00Z"),
    });
    expect(day3Summary.totals).toMatchObject({ inserted: 0, sectionsMerged: 1 });

    const dec16Response = await worker.fetch(
      new Request(`${EXPORT_BASE_URL}?date=2026-12-16`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(dec16Response.status).toBe(200);
    const dec16Body = (await dec16Response.json()) as ExportResponseBody;

    expect(dec16Body.date).toBe("2026-12-16");
    expect(dec16Body.count).toBe(1);
    expect(dec16Body.records).toHaveLength(1);
    const exported = dec16Body.records[0]!;
    assertValidSchemaRecord(exported);
    expect(exported.fetched_at).toBe("2026-12-14T03:00:00Z");
    expect(exported.sections).toEqual(["singapore", "business"]);
    expect("updated_at" in exported).toBe(false);

    // No longer exported under 2026-12-14 because updated_at moved to 2026-12-16T10:00:00Z.
    const dec14Response = await worker.fetch(
      new Request(`${EXPORT_BASE_URL}?date=2026-12-14`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(dec14Response.status).toBe(200);
    const dec14Body = (await dec14Response.json()) as ExportResponseBody;
    expect(dec14Body.count).toBe(0);
  });

  it("round-trips ingestAllFeeds -> GET /export with every record passing record.schema.json and omitting updated_at", async () => {
    const summary = await ingestAllFeeds(env, {
      fetchFn: createMockFetch(),
      now: () => new Date("2026-12-16T01:00:00Z"),
    });
    expect(summary.totals.errors).toBe(0);
    expect(summary.totals.inserted).toBeGreaterThan(100);

    const response = await worker.fetch(
      new Request(`${EXPORT_BASE_URL}?date=2026-12-16`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");

    const rawJson = await response.text();
    expect(rawJson).not.toContain('"updated_at"');

    const body = JSON.parse(rawJson) as ExportResponseBody;
    expect(body.date).toBe("2026-12-16");
    expect(body.count).toBe(summary.totals.inserted);
    expect(body.records).toHaveLength(summary.totals.inserted);
    expect(new Set(body.records.map((record) => record.source))).toEqual(new Set(NEWS_SOURCES));

    const mergedRecords = body.records.filter(
      (record) =>
        record.source === "cna" &&
        record.sections.includes("singapore") &&
        record.sections.includes("business"),
    );
    expect(mergedRecords).toHaveLength(1);

    for (const record of body.records) {
      expect("updated_at" in record).toBe(false);
      expect(record.schema_version).toBe(1);
      assertValidSchemaRecord(record);
    }
  });
});

describe("timingSafeEqual", () => {
  const encoder = new TextEncoder();

  it("compares UTF-8 byte arrays accurately across equal, differing, and mismatched-length inputs", () => {
    expect(timingSafeEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true);
    expect(timingSafeEqual(encoder.encode("secret-token"), encoder.encode("secret-token"))).toBe(
      true,
    );
    expect(timingSafeEqual(encoder.encode("secret-token"), encoder.encode("secret-tokeN"))).toBe(
      false,
    );
    expect(timingSafeEqual(encoder.encode("short"), encoder.encode("longer-token"))).toBe(false);
    expect(timingSafeEqual(encoder.encode("longer-token"), encoder.encode("short"))).toBe(false);
  });

  it("delegates to crypto.subtle.timingSafeEqual when present without throwing on mismatched lengths", () => {
    const subtleRecord = crypto.subtle as unknown as Record<string, unknown>;
    const original = subtleRecord["timingSafeEqual"];
    const calls: [number, number][] = [];
    subtleRecord["timingSafeEqual"] = (a: ArrayBufferView, b: ArrayBufferView): boolean => {
      calls.push([a.byteLength, b.byteLength]);
      if (a.byteLength !== b.byteLength) {
        throw new TypeError("Input buffers must have the same byte length");
      }
      const left = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      const right = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
      return left.every((byte, idx) => byte === right[idx]);
    };

    try {
      expect(timingSafeEqual(encoder.encode("abc"), encoder.encode("abc"))).toBe(true);
      expect(timingSafeEqual(encoder.encode("abc"), encoder.encode("abd"))).toBe(false);
      expect(timingSafeEqual(encoder.encode("ab"), encoder.encode("abcd"))).toBe(false);
      expect(calls).toEqual([
        [3, 3],
        [3, 3],
        [4, 4],
      ]);
    } finally {
      if (original === undefined) {
        delete subtleRecord["timingSafeEqual"];
      } else {
        subtleRecord["timingSafeEqual"] = original;
      }
    }
  });
});
