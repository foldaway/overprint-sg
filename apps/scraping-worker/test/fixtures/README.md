# Scraping Worker Feed Fixtures

Saved read-only samples of all seven configured Singapore news feeds plus one `<head>`-only Mothership article document for parser and normaliser unit tests.

- **Capture date:** `2026-12-16`
- **Request `User-Agent`:** `SGNewsOverprint/0.1 (+https://github.com/sg-news-overprint/sg-news-overprint)`

---

## 1. Saved Fixture Files

| File | Source | Exact URL Captured | Kind | Items / Entries | Notes |
|---|---|---|---|---|---|
| `cna-singapore.xml` | CNA Singapore | `https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=10416` | RSS 2.0 | 20 `<item>` | Unmodified live response (20,271 bytes). Channel `<title>` is `Latest News`; `<category>` contains comma-separated labels (e.g. `Women ,CNA Lifestyle ,Singapore`). |
| `cna-business.xml` | CNA Business | `https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=6936` | RSS 2.0 | 20 `<item>` | Unmodified live response (17,341 bytes). Channel `<title>` is `Latest News`; 18 of 20 items have an empty `<description></description>`. |
| `st-singapore.xml` | ST Singapore | `https://www.straitstimes.com/news/singapore/rss.xml` | RSS 2.0 | 43 `<item>` | Unmodified live response (32,443 bytes). Channel `<title>` is `The Straits Times World News`; `<description>` wraps standfirsts in escaped `<p>...</p>`. |
| `st-business.xml` | ST Business | `https://www.straitstimes.com/news/business/rss.xml` | RSS 2.0 | 34 `<item>` | Unmodified live response (24,559 bytes). Channel `<title>` is `The Straits Times World News`; see §3 below for path, category, and wire-copy analysis. |
| `asiaone-singapore.xml` | AsiaOne Singapore | `https://www.asiaone.com/rss-feed/2` | RSS 2.0 | 10 `<item>` | Unmodified live response (14,322 bytes). Uses `http://` links in `<link>`, non-permalink numeric `<guid isPermaLink="false">`, and multi-sentence excerpts with `&nbsp;` entities in `<description>`. |
| `independent.xml` | The Independent Singapore | `https://theindependent.sg/feed.xml` | RSS 2.0 | 12 `<item>` (trimmed from 50) | Raw feed was 440,189 bytes (50 full-text items). Trimmed cleanly after the first 12 complete `<item>...</item>` elements with closing `</channel></rss>` tags (108,018 bytes), preserving full `<content:encoded>`, `<description>`, `<category>`, and `<pubDate>` structure. Channel `<title>` is `Sportsry  RSS Feed`. |
| `mothership-sitemap.xml` | Mothership | `https://mothership.sg/feed/` | XML Sitemap (`<urlset>`) | 11 `<url>` (homepage + 10 articles) | Unmodified live response (3,439 bytes). First `<url>` entry is the root `https://mothership.sg` (`priority` `1.0`); remaining 10 `<url>` entries are recent article URLs with `<lastmod>` (+08:00) and `<image:image>`. |
| `mothership-article-head.html` | Mothership article `<head>` | `https://mothership.sg/2026/12/hdb-write-off-under-collected-season-parking/` | HTML `<head>` | 1 article metadata head | Selected from `mothership-sitemap.xml` and truncated immediately after `</head>` with `\n</html>\n` appended (4,192 bytes). Stores zero `<body>` or article body text; contains `og:title`, `og:description`, `og:url`, `<meta name="category_name" content="News">`, and `<meta name="authors" content="Gawain Pek">` (no `article:published_time` tag in `<head>`). |

---

## 2. `robots.txt` Findings (Checked Before Fetching)

All five domains were queried at `/robots.txt` on `2026-12-16` with `User-Agent: SGNewsOverprint/0.1 (+https://github.com/sg-news-overprint/sg-news-overprint)` prior to requesting any feed or article URL.

| Domain | `robots.txt` Status | `User-agent: *` Rules Relevant to Target Paths | Result |
|---|---|---|---|
| `www.channelnewsasia.com` | HTTP 200 | Declares `Crawl-delay: 10` and `Disallow: /api/*`, with an explicit override `Allow: /api/v1/rss-outbound-feed` (line 41). Under RFC 9309 longest-match precedence, `/api/v1/rss-outbound-feed?_format=xml&category=...` is explicitly permitted. | **Allowed** (respect `Crawl-delay: 10` between CNA requests) |
| `www.straitstimes.com` | HTTP 200 | Declares `Crawl-delay: 10`. Disallows CMS/account/newsletter paths (`/stplus`, `/admin/`, `/search/`, `/content/`, `/newslettersignup`, `/newsletter-manage`, etc.); `/news/singapore/rss.xml` and `/news/business/rss.xml` match no `Disallow` directive. | **Allowed** (respect `Crawl-delay: 10` between ST requests) |
| `www.asiaone.com` | HTTP 200 | Declares `Crawl-delay: 60`. Disallows Drupal internal/admin/user paths (`/misc/`, `/modules/`, `/core/`, `/admin/`, `/search/`, `/user/*`); `/rss-feed/2` matches no `Disallow` directive. | **Allowed** (hourly cron satisfies `Crawl-delay: 60`) |
| `theindependent.sg` | HTTP 200 | Declares `Allow: /` and disallows `/api/`, `/admin/`, and `/_astro/`. `/feed.xml` is permitted. | **Allowed** |
| `mothership.sg` | HTTP 200 | Contains `User-agent: * Disallow: /*/fb/*` and `User-agent: * Disallow: /*/amp/*`. `/feed/` and standard `/YYYY/MM/<slug>/` article URLs (excluding `/fb/` and `/amp/` variants) are permitted. | **Allowed** (skip any `/*/fb/*` or `/*/amp/*` URLs) |

---

## 3. ST Business Feed Inspection Findings

Inspection of `st-business.xml` (`https://www.straitstimes.com/news/business/rss.xml`, 34 items spanning `2026-12-14T10:00:00+08:00` to `2026-12-16T07:55:00+08:00`, ~46 hours / ~18 items per day):

### 3.1 URL Section and Subsection Path Patterns

Unlike `st-singapore.xml`—where 23 of 43 items carry subsection segments (`/singapore/courts-crime/<slug>`, `/singapore/politics/<slug>`, `/singapore/health/<slug>`, `/singapore/transport/<slug>`, `/singapore/community/<slug>`, `/singapore/environment/<slug>`, plus 1 cross-posted `/tech/<slug>`) and 20 sit at `/singapore/<slug>`—almost all ST Business items use a flat two-segment URL path:

| URL Path Pattern | Count (of 34) | Share | Observed Subsection Value |
|---|---:|---:|---|
| `/business/<slug>` | 29 | 85.3% | `null` (top-level `/business/...`, no subsection segment) |
| `/business/companies-markets/<slug>` | 5 | 14.7% | `companies-markets` |

Key takeaways for the ST Business adapter:
- `subsectionFromUrl: /straitstimes\.com\/business\/([a-z0-9-]+)\//` (requiring a trailing slash after the subsection segment so it does not capture the article `<slug>`) cleanly extracts `"companies-markets"` for three-segment URLs and yields `null` for the 29 top-level `/business/<slug>` URLs.
- No other `/business/<sub>/` path segments (such as `economy`, `property`, `banking`, or `invest`) appear in this sample; stories on MAS policy, Budget 2027, Singapore GDP forecasts, Singapore REITs, UOB/DBS shares, SIA Group, Sheng Siong, and Sembcorp all sit directly under `/business/<slug>`.
- Restricting ST Business by URL subsection is **not viable** for filtering out international wire stories: `/business/companies-markets/` mixes local company stories (Castlery, SGX Next 50) with Wall Street market wraps (Nvidia, Oracle, US stocks), while most domestic Singapore business coverage uses top-level `/business/<slug>`.
- One column/series prefix appears in `<title>` and slug: `ST Headstart: Out of office but still online?` (`/business/st-headstart-out-of-office-but-still-online`).

### 3.2 `<category>` Tags and Item XML Structure

- **`<category>` tags:** **None (0 `<category>` elements** anywhere in `st-business.xml`, matching `st-singapore.xml`).
- Every `<item>` contains the same six child elements:
  - `<title>` — plain headline text (note occasional U+00A0 non-breaking spaces, e.g. `Economists lift\u00a0Singapore’s 2027 GDP forecast...`).
  - `<link>` — canonical `https://www.straitstimes.com/business/...` URL without query parameters.
  - `<description>` — single-sentence standfirst wrapped in HTML-escaped `<p>...</p>` tags (with occasional entities such as `S&amp;P 500`). Unlike `cna-business.xml` (where 18 of 20 items have an empty `<description>`), all 34 items in `st-business.xml` populate `<description>`.
  - `<guid isPermaLink="true">` — identical to `<link>`.
  - `<pubDate>` — RFC-2822 timestamp in `+0800`.
  - `<source url="https://www.straitstimes.com/news/business/rss.xml">The Straits Times</source>` — hardcoded to `The Straits Times` on all 34 items. There is no `<dc:creator>`, `<author>`, or `<media:thumbnail>` element.

### 3.3 Observed Wire-Copy Indicators

- **Zero explicit wire metadata in the RSS XML:** `<source>` always reads `The Straits Times`, and `<description>` contains only a one-sentence standfirst without `(REUTERS)`, `(BLOOMBERG)`, or `(AFP)` datelines or credits. (By contrast, `cna-business.xml` exposes Reuters watermarks/filenames in `<media:thumbnail>` URLs on 15 of 20 items.)
- **Substantial international / likely wire share (~53%):** Out of 34 items, 14 cover Singapore companies, markets, or policy (Radiant World/Glencore ×2, Castlery, SIA Group, SGX Next 50, Singapore REITs, Singapore Q1 2027 business sentiment, Sheng Siong/DBS, MAS economists survey, UOB/DBS bank sell-off, Micron/Apple/Visa Singapore top-up tax, SMF Budget 2027 wish list, MAS basic insurance framework, Sembcorp/B.Grimm Power), 2 are general workplace features (`ST Headstart: Out of office but still online?` and `What happened to remote and hybrid working?`), and **18 (~53%)** are international corporate, market-wrap, or macro stories (US equities/Wall Street, Nvidia, Oracle, Armani/L'Oréal, SK Hynix, Samsung Electro-Mechanics, Warren Buffett, Bitcoin, Houthi/IEA oil wrap, RBA gold sales, Thai Airways, Chinese chip executive, Asian stock wraps).
- **Surface headline/standfirst cues observed (partial coverage only):**
  - Attribution suffixes in `<title>`:
    - `, sources say` — *"Armani close to stake sale to L’Oreal, Essilux, valuing group at $7.4 billion, sources say"*
    - `, FT reports` — *"Nvidia offers Amazon up to a year to pay for AI chips, FT reports"*
    - `: Report` — *"SK Hynix to build semiconductor facility in Japan: Report"*
    - `: Local media reports` — *"Thai Airways set to appoint its first female CEO: Local media reports"*
    - Caution: colon suffixes also appear on domestic Singapore stories (`: Survey`, `: MAS survey`), so a generic `/: [A-Za-z ]+$/` rule would misclassify local stories unless restricted to specific attribution tokens (`Report`, `Reports`, `Sources`).
  - Wire-style market-wrap sentences in `<description>`: e.g. *"The Dow Jones Industrial Average fell 780.52 points, or 1.61%, to 47,719.03."* and *"The Dow Jones Industrial Average fell 494.33 points, or 1.01%, to 48,499.55, the S&P 500 lost 81.59 points, or 1.15%, to 6,984.58."*
  - Most international items (e.g. Warren Buffett, Bitcoin, oil rebound, Asian stocks, Oracle backlog, Memory chip prices) carry no attribution suffix in `<title>` or `<description>`, confirming that v1 metadata alone cannot reliably tag all wire copy without article bodies.
