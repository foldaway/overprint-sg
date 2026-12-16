import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseHeadMeta, readHeadHtml } from "../src/parsers/headmeta.js";
import { parseRssFeed } from "../src/parsers/rss.js";
import { parseSitemap } from "../src/parsers/sitemap.js";

function fixture(filename: string): string {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${filename}`, import.meta.url).href), "utf8");
}

describe("parseRssFeed on saved feeds", () => {
  it.each([
    ["cna-singapore.xml", 20],
    ["cna-business.xml", 20],
    ["st-singapore.xml", 43],
    ["st-business.xml", 34],
    ["asiaone-singapore.xml", 10],
    ["independent.xml", 12],
  ] as const)("reads every item with title, link and date: %s", (filename, count) => {
    const items = parseRssFeed(fixture(filename));
    expect(items).toHaveLength(count);
    for (const item of items) {
      expect(item.title).not.toBe("");
      expect(item.link).toMatch(/^https?:\/\//);
      expect(item.pubDate).toMatch(/^\w{3}, \d{2} \w{3} 2026 \d{2}:\d{2}:\d{2} (?:[+-]\d{4}|GMT)$/);
      expect(item.title).toBe(item.title.trim());
    }
  });

  it("ignores channel-level elements (CNA Singapore)", () => {
    const items = parseRssFeed(fixture("cna-singapore.xml"));
    expect(items.map((item) => item.title)).not.toContain("Latest News");
    expect(items[0]).toEqual({
      title:
        "At 10, she co-founded a free violin programme for low-income kids – a decade later, she’s still teaching",
      link: "https://www.channelnewsasia.com/lifestyle/women/heema-izzati-zainudin-heartstrings-free-violin-lessons-children-6601741",
      guid: "https://www.channelnewsasia.com/lifestyle/women/heema-izzati-zainudin-heartstrings-free-violin-lessons-children-6601741",
      description:
        "What began with four students has grown into a programme that has supported more than 40 young musicians, including children with special needs. For singer-songwriter Heema Izzati Zainudin, music is about giving others opportunities they might otherwise miss out on.",
      pubDate: "Wed, 16 Dec 2026 07:22:28 +0800",
      categories: ["Women", "CNA Lifestyle", "Singapore"],
    });
    expect(items.at(-1)?.pubDate).toBe("Tue, 15 Dec 2026 12:02:20 +0800");
  });

  it("splits comma-separated categories and keeps single ones (CNA)", () => {
    const items = parseRssFeed(fixture("cna-singapore.xml"));
    expect(items.filter((item) => item.categories.join() === "Singapore")).toHaveLength(12);
    expect(items.some((item) => item.categories.join("|") === "Singapore|World")).toBe(true);
    for (const item of items) {
      expect(item.categories.length).toBeGreaterThan(0);
      for (const label of item.categories) {
        expect(label).toBe(label.trim());
        expect(label).not.toContain(",");
      }
    }
  });

  it("returns null for the empty descriptions of CNA Business and decodes &#039;", () => {
    const items = parseRssFeed(fixture("cna-business.xml"));
    expect(items.filter((item) => item.description === null)).toHaveLength(18);
    expect(items[0]).toMatchObject({
      title: "Australia's Universal Store reports cyber breach involving customer, employee data",
      description: null,
      guid: "https://www.channelnewsasia.com/business/australias-universal-store-reports-cyber-breach-involving-customer-employee-data-6719031",
      categories: ["Business"],
      pubDate: "Wed, 16 Dec 2026 08:53:50 +0800",
    });
  });

  it("decodes escaped HTML once and leaves tags for cleanText (ST)", () => {
    const items = parseRssFeed(fixture("st-singapore.xml"));
    expect(items[0]).toEqual({
      title:
        "Besides guardrails for AI, countries should be concerned about using it to improve lives: PM Wong",
      link: "https://www.straitstimes.com/singapore/politics/besides-guardrails-for-ai-countries-should-be-concerned-about-using-it-to-improve-lives-pm-wong",
      guid: "https://www.straitstimes.com/singapore/politics/besides-guardrails-for-ai-countries-should-be-concerned-about-using-it-to-improve-lives-pm-wong",
      description:
        "<p>S'pore is concerned that it is not moving fast enough to use AI to create value, he said at the G20 summit.</p>",
      pubDate: "Wed, 16 Dec 2026 07:08:18 +0800",
      categories: [],
    });
    expect(items.at(-1)?.pubDate).toBe("Mon, 14 Dec 2026 10:57:03 +0800");
    for (const item of items) {
      expect(item.categories).toEqual([]);
      expect(item.description).toMatch(/^<p>[\s\S]*<\/p>$/);
    }
  });

  it("does not take the channel pubDate or <source> as item data (ST Business)", () => {
    const items = parseRssFeed(fixture("st-business.xml"));
    expect(items[0]?.title).toBe("Radiant World executive admits fabricating e-mails from Glencore");
    expect(items[0]?.pubDate).toBe("Wed, 16 Dec 2026 07:55:00 +0800");
    expect(items.at(-1)?.pubDate).toBe("Mon, 14 Dec 2026 10:00:00 +0800");
    expect(items.some((item) => item.title === "The Straits Times")).toBe(false);
    expect(items.some((item) => item.title.includes(" "))).toBe(true);
  });

  it("keeps non-permalink guids and double-escaped entities (AsiaOne)", () => {
    const items = parseRssFeed(fixture("asiaone-singapore.xml"));
    expect(items[0]).toMatchObject({
      title: "AI-created menus and visuals at Tampines pasar malam spark debate",
      link: "http://www.asiaone.com/singapore/ai-menus-visuals-tampines-pasar-malam-debate",
      guid: "754742",
      pubDate: "Wed, 16 Dec 2026 08:30:00 +0800",
      categories: [],
    });
    // "&amp;nbsp;" is decoded once to the literal text "&nbsp;"; cleanText finishes the job.
    expect(items[1]?.description).toContain("&nbsp;Singapore will transition");
    expect(items[1]?.title).toBe(
      "Haven't installed OBU for your vehicle? Do so by Jan 1 or you could face fines and jail",
    );
  });

  it("unwraps CDATA and never leaks <content:encoded> bodies (The Independent)", () => {
    const xml = fixture("independent.xml");
    expect(xml.match(/<content:encoded>/g)).toHaveLength(12);
    const items = parseRssFeed(xml);
    expect(items).toHaveLength(12);
    expect(items[0]?.title).toBe(
      "'Worth it or not?': Singapore mother of two weighs returning to full-time work for an extra $2,000 a month",
    );
    expect(items[0]?.pubDate).toBe("Tue, 15 Dec 2026 22:30:30 GMT");
    expect(items[0]?.categories).toEqual(["Lifestyle"]);
    expect(items[0]?.guid).toBe(items[0]?.link);
    expect(items.at(-1)?.categories).toEqual(["Sports"]);
    expect(items.at(-1)?.pubDate).toBe("Tue, 15 Dec 2026 06:22:24 GMT");
    expect(items[0]?.description).toMatch(/^<p><span style="color: rgb\(0, 0, 0\);">SINGAPORE: With her/);

    // This feed repeats the whole article in <description> too (identical to <content:encoded>),
    // so the parser returns it as written; Step 8 must keep only the first sentence.
    // Nothing else may appear: no CDATA markers and no <content:encoded> text of its own.
    const serialised = JSON.stringify(items);
    expect(serialised).not.toContain("CDATA");
    expect(serialised).not.toContain("content:encoded");
    const descriptions = [...xml.matchAll(/<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/g)];
    expect(items.map((item) => item.description)).toEqual(descriptions.map((match) => match[1]));
  });

  it("skips <content:encoded> without decoding it, even when it holds item-like markup", () => {
    const xml = `<rss><channel><item>
      <title>A &amp; B</title>
      <description><![CDATA[Short standfirst]]></description>
      <content:encoded><![CDATA[<item><title>Fake</title></item></content:encoded>&amp;]]></content:encoded>
      <content:encoded>&lt;title&gt;Plain-escaped body&lt;/title&gt;</content:encoded>
      <link>https://example.com/a</link>
    </item></channel></rss>`;
    expect(parseRssFeed(xml)).toEqual([
      {
        title: "A & B",
        link: "https://example.com/a",
        guid: null,
        description: "Short standfirst",
        pubDate: null,
        categories: [],
      },
    ]);
  });

  it("handles missing fields, mixed CDATA and text, and repeated category tags", () => {
    const xml = `<rss><channel><title>Feed</title><item>
      <title><![CDATA[Cats &amp; dogs]]> &amp; more</title>
      <description>   </description>
      <category>News, Politics </category>
      <category><![CDATA[Singapore, News]]></category>
      <category> </category>
      <category/>
      </item><item></item></channel></rss>`;
    const items = parseRssFeed(xml);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      title: "Cats &amp; dogs & more",
      link: "",
      guid: null,
      description: null,
      pubDate: null,
      categories: ["News", "Politics", "Singapore", "News"],
    });
    expect(items[1]).toEqual({
      title: "",
      link: "",
      guid: null,
      description: null,
      pubDate: null,
      categories: [],
    });
  });

  it("returns no items for empty or item-less input", () => {
    expect(parseRssFeed("")).toEqual([]);
    expect(parseRssFeed("<rss><channel><items>x</items></channel></rss>")).toEqual([]);
  });
});

describe("parseSitemap", () => {
  it("reads loc and lastmod of every url in the Mothership sitemap", () => {
    const entries = parseSitemap(fixture("mothership-sitemap.xml"));
    expect(entries).toHaveLength(11);
    expect(entries[0]).toEqual({
      loc: "https://mothership.sg",
      lastmod: "2026-12-15T22:01:52+08:00",
    });
    expect(entries[1]).toEqual({
      loc: "https://mothership.sg/2026/12/2-women-fighting-lucky-plaza/",
      lastmod: "2026-12-15T12:46:26+08:00",
    });
    expect(entries[3]).toEqual({
      loc: "https://mothership.sg/2026/12/hdb-write-off-under-collected-season-parking/",
      lastmod: "2026-12-15T15:06:47+08:00",
    });
    for (const entry of entries) {
      expect(entry.loc).toMatch(/^https:\/\/mothership\.sg/);
      expect(entry.loc).not.toContain("static.mothership.sg");
      expect(entry.lastmod).toMatch(/^2026-12-1\dT\d{2}:\d{2}:\d{2}\+08:00$/);
    }
  });

  it("handles CDATA, whitespace, missing lastmod and entries without loc", () => {
    const xml = `<urlset>
      <url><loc>
        <![CDATA[https://example.com/a?x=1&y=2]]>
      </loc><lastmod>  2026-01-02  </lastmod></url>
      <url><loc>https://example.com/b?x=1&amp;y=2</loc><lastmod></lastmod></url>
      <url><lastmod>2026-01-03</lastmod></url>
      <url><loc>https://example.com/c</loc></url>
    </urlset>`;
    expect(parseSitemap(xml)).toEqual([
      { loc: "https://example.com/a?x=1&y=2", lastmod: "2026-01-02" },
      { loc: "https://example.com/b?x=1&y=2", lastmod: null },
      { loc: "https://example.com/c", lastmod: null },
    ]);
    expect(parseSitemap("")).toEqual([]);
  });
});

describe("parseHeadMeta", () => {
  it("reads the saved Mothership article head", () => {
    expect(parseHeadMeta(fixture("mothership-article-head.html"))).toEqual({
      ogTitle:
        "HDB to seek board approval to write off S$970,000 in under-collected season parking fees",
      ogDescription: "Recovery is not feasible as substantial historical tracing is required.",
      canonicalUrl: null,
      publishedTime: null,
    });
  });

  it("accepts any attribute order, quote style and tag closing", () => {
    const html = `<html><head>
      <meta content="Reversed &amp; ready" property="og:title">
      <meta content='Single &quot;quoted&quot; text' property='og:description' />
      <META PROPERTY="ARTICLE:PUBLISHED_TIME" CONTENT="2026-12-15T10:00:00+08:00">
      <link href="https://example.com/canonical" rel="canonical" />
    </head><body></body></html>`;
    expect(parseHeadMeta(html)).toEqual({
      ogTitle: "Reversed & ready",
      ogDescription: 'Single "quoted" text',
      canonicalUrl: "https://example.com/canonical",
      publishedTime: "2026-12-15T10:00:00+08:00",
    });
  });

  it("handles unquoted values, name= keys, multi-token rel and multi-line attributes", () => {
    const html = `<head>
      <meta name=og:title content=Plain>
      <meta
         name="og:description"
         content="Line one
            line two">
      <link rel="alternate canonical" href='/relative'>
    </head>`;
    expect(parseHeadMeta(html)).toMatchObject({
      ogTitle: "Plain",
      ogDescription: "Line one line two",
      canonicalUrl: "/relative",
    });
  });

  it("falls back to <meta name=description> but never to <title>", () => {
    const html = `<head>
      <title>Page title - Site</title>
      <meta name="description" content="Plain description">
    </head>`;
    expect(parseHeadMeta(html)).toEqual({
      ogTitle: null,
      ogDescription: "Plain description",
      canonicalUrl: null,
      publishedTime: null,
    });
    const both = `<head><meta name="description" content="Plain"><meta property="og:description" content="Open Graph"></head>`;
    expect(parseHeadMeta(both).ogDescription).toBe("Open Graph");
  });

  it("reads JSON-LD datePublished, including @graph and malformed JSON", () => {
    const direct = `<head><script type="application/ld+json">{"@type":"NewsArticle","datePublished":"2026-12-14T08:00:00+08:00"}</script></head>`;
    expect(parseHeadMeta(direct).publishedTime).toBe("2026-12-14T08:00:00+08:00");

    const graph = `<head><script type='application/ld+json'>{"@graph":[{"@type":"WebSite"},{"@type":"Article","datePublished":"2026-12-13T01:02:03Z"}]}</script></head>`;
    expect(parseHeadMeta(graph).publishedTime).toBe("2026-12-13T01:02:03Z");

    const broken = `<head><script type="application/ld+json">{"datePublished": "2026-12-12T00:00:00Z",}</script></head>`;
    expect(parseHeadMeta(broken).publishedTime).toBe("2026-12-12T00:00:00Z");
  });

  it("prefers article:published_time, then JSON-LD, then og:updated_time", () => {
    const ld = `<script type="application/ld+json">{"datePublished":"2026-01-02T00:00:00Z"}</script>`;
    const updated = `<meta property="og:updated_time" content="2026-01-03T00:00:00Z">`;
    const published = `<meta property="article:published_time" content="2026-01-01T00:00:00Z">`;
    expect(parseHeadMeta(`<head>${updated}${ld}${published}</head>`).publishedTime).toBe(
      "2026-01-01T00:00:00Z",
    );
    expect(parseHeadMeta(`<head>${updated}${ld}</head>`).publishedTime).toBe("2026-01-02T00:00:00Z");
    expect(parseHeadMeta(`<head>${updated}</head>`).publishedTime).toBe("2026-01-03T00:00:00Z");
  });

  it("ignores comments, other scripts, empty content and anything after </head>", () => {
    const html = `<head>
      <!-- <meta property="og:title" content="Commented out"> -->
      <script>document.write('<meta property="og:title" content="From script">')</script>
      <meta property="og:title" content="   ">
      <meta property="og:title" content="First real">
      <meta property="og:title" content="Second real">
    </HEAD>
    <body><meta property="og:description" content="Body meta"></body>`;
    expect(parseHeadMeta(html)).toEqual({
      ogTitle: "First real",
      ogDescription: null,
      canonicalUrl: null,
      publishedTime: null,
    });
  });

  it("returns all nulls for an empty document", () => {
    expect(parseHeadMeta("")).toEqual({
      ogTitle: null,
      ogDescription: null,
      canonicalUrl: null,
      publishedTime: null,
    });
  });
});

describe("readHeadHtml", () => {
  const encoder = new TextEncoder();

  /** Stream that only produces a chunk when the reader asks for it, and records activity. */
  function trackedResponse(chunks: Uint8Array[]): {
    response: Response;
    state: { pulled: number; cancelled: boolean };
  } {
    const state = { pulled: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = chunks[state.pulled];
          state.pulled += 1;
          if (chunk === undefined) {
            controller.close();
          } else {
            controller.enqueue(chunk);
          }
        },
        cancel() {
          state.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { response: new Response(body), state };
  }

  it("stops and cancels the stream at </head> without reading later chunks", async () => {
    const { response, state } = trackedResponse([
      encoder.encode("<!DOCTYPE html><html><head><title>T</title>"),
      encoder.encode('<meta property="og:title" content="Hi"></he'),
      encoder.encode("ad><body>"),
      encoder.encode("TRAILING BODY ONE"),
      encoder.encode("TRAILING BODY TWO"),
    ]);
    const html = await readHeadHtml(response);
    expect(html).toBe(
      '<!DOCTYPE html><html><head><title>T</title><meta property="og:title" content="Hi"></head>',
    );
    expect(state.pulled).toBe(3);
    expect(state.cancelled).toBe(true);
  });

  it("matches </HEAD > case-insensitively and cuts the chunk it appears in", async () => {
    const { response, state } = trackedResponse([
      encoder.encode("<HEAD><title>x</title></HEAD ><BODY>ignored"),
      encoder.encode("never read"),
    ]);
    expect(await readHeadHtml(response)).toBe("<HEAD><title>x</title></HEAD >");
    expect(state.pulled).toBe(1);
    expect(state.cancelled).toBe(true);
  });

  it("finds </head> split across chunks and across a multi-byte character", async () => {
    const bytes = encoder.encode("<head><title>Café – ✓</title></head><body>x");
    const splitInsideChar = bytes.indexOf(0xc3) + 1;
    const { response } = trackedResponse([
      bytes.slice(0, splitInsideChar),
      bytes.slice(splitInsideChar, bytes.length - 4),
      bytes.slice(bytes.length - 4),
    ]);
    expect(await readHeadHtml(response)).toBe("<head><title>Café – ✓</title></head>");
  });

  it("honours maxBytes when no </head> arrives, and cancels", async () => {
    const { response, state } = trackedResponse([
      encoder.encode("<head>aaaa"),
      encoder.encode("bbbbbbbb"),
      encoder.encode("</head>"),
    ]);
    const html = await readHeadHtml(response, 14);
    expect(html).toBe("<head>aaaabbbb");
    expect(state.pulled).toBe(2);
    expect(state.cancelled).toBe(true);
  });

  it("does not return a </head> that lies beyond maxBytes", async () => {
    const { response } = trackedResponse([encoder.encode("<head>abc</head>")]);
    expect(await readHeadHtml(response, 10)).toBe("<head>abc<");
  });

  it("returns the whole body when the stream ends without </head>", async () => {
    const { response, state } = trackedResponse([encoder.encode("<p>"), encoder.encode("short")]);
    expect(await readHeadHtml(response)).toBe("<p>short");
    expect(state.pulled).toBe(3);
  });

  it("returns an empty string for a response without a body", async () => {
    expect(await readHeadHtml(new Response(null, { status: 204 }))).toBe("");
  });

  it("reads the saved Mothership head through a Response", async () => {
    const html = fixture("mothership-article-head.html");
    const response = new Response(html);
    const head = await readHeadHtml(response);
    expect(head.endsWith("</head>")).toBe(true);
    expect(head).not.toContain("<html>\n</html>");
    expect(parseHeadMeta(head).ogTitle).toBe(
      "HDB to seek board approval to write off S$970,000 in under-collected season parking fees",
    );
  });
});
