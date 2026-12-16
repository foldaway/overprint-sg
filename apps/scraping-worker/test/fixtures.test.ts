import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FIXTURES_DIR_URL = new URL("./fixtures/", import.meta.url);

const RSS_FIXTURES = [
  "cna-singapore.xml",
  "cna-business.xml",
  "st-singapore.xml",
  "st-business.xml",
  "asiaone-singapore.xml",
  "independent.xml",
] as const;

const SITEMAP_FIXTURE = "mothership-sitemap.xml";
const HEAD_HTML_FIXTURE = "mothership-article-head.html";

const ALL_FIXTURES = [...RSS_FIXTURES, SITEMAP_FIXTURE, HEAD_HTML_FIXTURE] as const;

function fixturePath(filename: string): string {
  return fileURLToPath(new URL(filename, FIXTURES_DIR_URL).href);
}

describe("saved feed and article head fixtures", () => {
  it.each(ALL_FIXTURES)("exists and is non-empty: %s", (filename) => {
    const path = fixturePath(filename);
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).size).toBeGreaterThan(0);

    const content = readFileSync(path, "utf8");
    expect(content.trim().length).toBeGreaterThan(0);
  });

  it.each(RSS_FIXTURES)(
    "contains well-formed RSS <rss>, <channel>, and <item> markers: %s",
    (filename) => {
      const xml = readFileSync(fixturePath(filename), "utf8");

      expect(xml).toMatch(/<\?xml\b/i);
      expect(xml).toContain("<rss");
      expect(xml).toContain("</rss>");
      expect(xml).toContain("<channel>");
      expect(xml).toContain("</channel>");

      const openItems = xml.match(/<item\b[^>]*>/g) ?? [];
      const closeItems = xml.match(/<\/item>/g) ?? [];
      expect(openItems.length).toBeGreaterThan(0);
      expect(openItems.length).toBe(closeItems.length);
    },
  );

  it("keeps independent.xml under 300 KB with >= 10 complete items and expected fields", () => {
    const path = fixturePath("independent.xml");
    expect(statSync(path).size).toBeLessThanOrEqual(300 * 1024);

    const xml = readFileSync(path, "utf8");
    const items = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/g) ?? [];
    expect(items.length).toBeGreaterThanOrEqual(10);

    expect(xml).toContain("<content:encoded>");
    expect(xml).toContain("</content:encoded>");
    expect(xml).toContain("<description>");
    expect(xml).toContain("<category>");
    expect(xml).toContain("<pubDate>");
  });

  it("contains valid XML sitemap markers in mothership-sitemap.xml", () => {
    const xml = readFileSync(fixturePath(SITEMAP_FIXTURE), "utf8");

    expect(xml).toMatch(/<\?xml\b/i);
    const hasUrlset = xml.includes("<urlset") && xml.includes("</urlset>");
    const hasSitemapIndex = xml.includes("<sitemapindex") && xml.includes("</sitemapindex>");
    expect(hasUrlset || hasSitemapIndex).toBe(true);
    expect(xml).toContain("<loc>https://mothership.sg/");
  });

  it("stores only <head> metadata (including og:title) and no <body> in mothership-article-head.html", () => {
    const html = readFileSync(fixturePath(HEAD_HTML_FIXTURE), "utf8");

    expect(html).toMatch(/<head\b/i);
    expect(html).toMatch(/<\/head>/i);
    expect(html).toContain("og:title");
    expect(html).toContain("og:description");
    expect(html).not.toMatch(/<body\b/i);
    expect(html.endsWith("</head>\n</html>\n")).toBe(true);
  });

  it("documents capture details and ST Business findings in test/fixtures/README.md", () => {
    const readmePath = fixturePath("README.md");
    expect(existsSync(readmePath)).toBe(true);

    const readme = readFileSync(readmePath, "utf8");
    expect(readme).toContain("2026-12-16");
    expect(readme).toContain("robots.txt");
    expect(readme).toContain("st-business.xml");
  });
});
