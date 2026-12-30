import { describe, expect, it } from "vitest";
import {
  buildUserAgent,
  canonicaliseUrl,
  cleanText,
  computeRecordId,
  extractFirstSentence,
  separateRunOnSentences,
  toUtcIso,
} from "../src/normalise.js";

describe("canonicaliseUrl", () => {
  it("removes the query string", () => {
    expect(canonicaliseUrl("https://example.com/news/story-1?utm_source=rss&id=7")).toBe(
      "https://example.com/news/story-1",
    );
  });

  it("removes the fragment", () => {
    expect(canonicaliseUrl("https://example.com/news/story-1#comments")).toBe(
      "https://example.com/news/story-1",
    );
  });

  it("removes a query string and a fragment together", () => {
    expect(canonicaliseUrl("https://example.com/a/b?x=1#top")).toBe("https://example.com/a/b");
  });

  it("removes an empty query marker and an empty fragment marker", () => {
    expect(canonicaliseUrl("https://example.com/a?#")).toBe("https://example.com/a");
  });

  it("lowercases the scheme and the hostname", () => {
    expect(canonicaliseUrl("HTTPS://WWW.CNA.Example.COM/News")).toBe(
      "https://www.cna.example.com/News",
    );
  });

  it("preserves the case of the path", () => {
    expect(canonicaliseUrl("https://example.com/Singapore/Some-Story")).toBe(
      "https://example.com/Singapore/Some-Story",
    );
  });

  it("upgrades http URLs to https", () => {
    expect(canonicaliseUrl("http://example.com/a?b=c")).toBe("https://example.com/a");
    expect(canonicaliseUrl("HTTP://Example.com/a")).toBe("https://example.com/a");
  });

  it("gives the same id to the http and https forms of one article", async () => {
    const http = canonicaliseUrl("http://www.asiaone.com/singapore/sfa-recall");
    const https = canonicaliseUrl("https://www.asiaone.com/singapore/sfa-recall");
    expect(http).toBe(https);
    expect(await computeRecordId(http)).toBe(await computeRecordId(https));
  });

  it("ignores surrounding whitespace", () => {
    expect(canonicaliseUrl("  https://example.com/a?b=c \n")).toBe("https://example.com/a");
  });

  it("is idempotent", () => {
    const once = canonicaliseUrl("https://Example.com/a/b?x=1#y");
    expect(canonicaliseUrl(once)).toBe(once);
  });

  it.each(["ftp://example.com/file", "mailto:news@example.com", "javascript:alert(1)", "file:///etc/passwd"])(
    "rejects the non-HTTP URL %s",
    (url) => {
      expect(() => canonicaliseUrl(url)).toThrow();
    },
  );

  it.each(["", "not a url", "/relative/path", "example.com/no-scheme"])(
    "rejects the invalid URL %j",
    (url) => {
      expect(() => canonicaliseUrl(url)).toThrow();
    },
  );
});

describe("computeRecordId", () => {
  it("matches the known SHA-1 vector for 'abc'", async () => {
    await expect(computeRecordId("abc")).resolves.toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
  });

  it("matches the known SHA-1 vector for the empty string", async () => {
    await expect(computeRecordId("")).resolves.toBe("da39a3ee5e6b4b0d3255bfef95601890afd80709");
  });

  it("matches the known SHA-1 vector for the quick brown fox", async () => {
    await expect(computeRecordId("The quick brown fox jumps over the lazy dog")).resolves.toBe(
      "2fd4e1c67a2d28fced849ee1bb76e7391b93eb12",
    );
  });

  it("returns 40 lowercase hexadecimal characters", async () => {
    const id = await computeRecordId("https://example.com/news/story-1");
    expect(id).toMatch(/^[0-9a-f]{40}$/);
  });

  it("is deterministic and differs for different URLs", async () => {
    const first = await computeRecordId("https://example.com/a");
    const second = await computeRecordId("https://example.com/a");
    const other = await computeRecordId("https://example.com/b");
    expect(first).toBe(second);
    expect(first).not.toBe(other);
  });

  it("hashes the UTF-8 bytes of non-ASCII input", async () => {
    await expect(computeRecordId("\u00e9")).resolves.toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("cleanText", () => {
  it("returns an empty string for null and undefined", () => {
    expect(cleanText(null)).toBe("");
    expect(cleanText(undefined)).toBe("");
  });

  it("returns an empty string for empty and whitespace-only input", () => {
    expect(cleanText("")).toBe("");
    expect(cleanText("  \n\t ")).toBe("");
  });

  it("returns plain text unchanged", () => {
    expect(cleanText("Plain headline")).toBe("Plain headline");
  });

  it("strips simple HTML tags", () => {
    expect(cleanText("<p>Hello <b>world</b></p>")).toBe("Hello world");
  });

  it("strips nested tags and tags with attributes", () => {
    expect(
      cleanText('<div class="a"><p><a href="https://x.test/?a=1&amp;b=2"><em>Linked</em> text</a></p></div>'),
    ).toBe("Linked text");
  });

  it("does not fuse words that are separated by block or break tags", () => {
    expect(cleanText("First<br>Second<br/>Third<br />Fourth")).toBe("First Second Third Fourth");
    expect(cleanText("<p>One</p><p>Two</p>")).toBe("One Two");
    expect(cleanText("<ul><li>Alpha</li><li>Beta</li></ul>")).toBe("Alpha Beta");
  });

  it("keeps inline tags from splitting a word", () => {
    expect(cleanText("Sing<b>apore</b>")).toBe("Singapore");
  });

  it("removes comments, scripts and styles with their content", () => {
    expect(cleanText("A<!-- hidden -->B")).toBe("AB");
    expect(cleanText("Before<script>alert('x')</script>After")).toBe("Before After");
    expect(cleanText("Before<style>p { color: red }</style>After")).toBe("Before After");
  });

  it("leaves a lone less-than sign that is not a tag", () => {
    expect(cleanText("5 < 6 and 7 > 3")).toBe("5 < 6 and 7 > 3");
  });

  it("decodes the named entities", () => {
    expect(cleanText("Tom &amp; Jerry")).toBe("Tom & Jerry");
    expect(cleanText("1 &lt; 2 &gt; 0")).toBe("1 < 2 > 0");
    expect(cleanText("He said &quot;hi&quot;")).toBe('He said "hi"');
    expect(cleanText("It&apos;s")).toBe("It's");
  });

  it("decodes &nbsp; to a regular space", () => {
    expect(cleanText("a&nbsp;b")).toBe("a b");
    expect(cleanText("a&nbsp;&nbsp;&nbsp;b")).toBe("a b");
    expect(cleanText("&nbsp;lead and trail&nbsp;")).toBe("lead and trail");
  });

  it("replaces a literal non-breaking space with a regular space", () => {
    expect(cleanText("a\u00a0b")).toBe("a b");
  });

  it("decodes the numeric entities for punctuation", () => {
    expect(cleanText("It&#039;s")).toBe("It's");
    expect(cleanText("It&#x27;s")).toBe("It's");
    expect(cleanText("S&#8217;pore")).toBe("S\u2019pore");
    expect(cleanText("&#8220;Quoted&#8221;")).toBe("\u201cQuoted\u201d");
    expect(cleanText("2020&#8211;2021")).toBe("2020\u20132021");
    expect(cleanText("Wait&#8212;what")).toBe("Wait\u2014what");
  });

  it("decodes arbitrary decimal and hexadecimal entities", () => {
    expect(cleanText("&#65;&#66;&#67;")).toBe("ABC");
    expect(cleanText("&#x41;&#X42;&#x43;")).toBe("ABC");
    expect(cleanText("&#x1F600;")).toBe("\u{1F600}");
    expect(cleanText("&#128512;")).toBe("\u{1F600}");
  });

  it("leaves invalid code points and unknown entities unchanged", () => {
    expect(cleanText("&#0;")).toBe("&#0;");
    expect(cleanText("&#1114112;")).toBe("&#1114112;");
    expect(cleanText("&#xD800;")).toBe("&#xD800;");
    expect(cleanText("&#99999999;")).toBe("&#99999999;");
    expect(cleanText("&notarealentity;")).toBe("&notarealentity;");
    expect(cleanText("AT&T and R&D")).toBe("AT&T and R&D");
  });

  it("does not decode an entity twice", () => {
    expect(cleanText("&amp;lt;")).toBe("&lt;");
  });

  it("keeps encoded tags as literal text", () => {
    expect(cleanText("&lt;b&gt;bold&lt;/b&gt;")).toBe("<b>bold</b>");
  });

  it("collapses consecutive whitespace to single spaces", () => {
    expect(cleanText("a   b\t\tc\n\nd\r\ne")).toBe("a b c d e");
  });

  it("trims leading and trailing whitespace", () => {
    expect(cleanText("  \n hello \t ")).toBe("hello");
  });

  it("handles a realistic feed description", () => {
    expect(
      cleanText(
        "<p>SINGAPORE&nbsp;&#8211; The Govt. said&nbsp;on Monday&#8217;s call that</p>\n<p>fares &lt; $2&amp;more.</p>",
      ),
    ).toBe("SINGAPORE \u2013 The Govt. said on Monday\u2019s call that fares < $2&more.");
  });
});

describe("extractFirstSentence", () => {
  it("returns an empty string for empty input", () => {
    expect(extractFirstSentence("")).toBe("");
    expect(extractFirstSentence("   ")).toBe("");
  });

  it("returns the first of several sentences", () => {
    expect(extractFirstSentence("First one. Second one. Third one.")).toBe("First one.");
  });

  it("handles question marks and exclamation marks", () => {
    expect(extractFirstSentence("Is it open? Yes it is.")).toBe("Is it open?");
    expect(extractFirstSentence("Watch out! More to come.")).toBe("Watch out!");
    expect(extractFirstSentence("Really?! Yes.")).toBe("Really?!");
  });

  it("returns the whole text when there is only one sentence", () => {
    expect(extractFirstSentence("Only one sentence.")).toBe("Only one sentence.");
  });

  it("returns the whole text when there is no sentence punctuation", () => {
    expect(extractFirstSentence("A headline with no full stop")).toBe(
      "A headline with no full stop",
    );
  });

  it("collapses whitespace and trims", () => {
    expect(extractFirstSentence("  Spread   over\n lines.  Next. ")).toBe("Spread over lines.");
  });

  it.each([
    ["Mr. Lee spoke on Monday. He left.", "Mr. Lee spoke on Monday."],
    ["Ms. Tan arrived. Others followed.", "Ms. Tan arrived."],
    ["Mrs. Lim said so. Then more.", "Mrs. Lim said so."],
    ["Dr. Goh joined the team. It grew.", "Dr. Goh joined the team."],
    ["St. Andrew's Road is closed. Use another route.", "St. Andrew's Road is closed."],
    ["The Govt. will help. Details follow.", "The Govt. will help."],
    ["Prof. Chua disagrees. Others agree.", "Prof. Chua disagrees."],
    ["Acme Co. posted gains. Rivals fell.", "Acme Co. posted gains."],
    ["Acme Pte Ltd. Holdings grew. Costs fell.", "Acme Pte Ltd. Holdings grew."],
    ["Acme Inc. is listed. It trades daily.", "Acme Inc. is listed."],
    ["Flight No. 7 landed. All safe.", "Flight No. 7 landed."],
    ["Fruit, e.g. apples, rose. Veg fell.", "Fruit, e.g. apples, rose."],
    ["Tools, i.e. hammers, sold well. Nails too.", "Tools, i.e. hammers, sold well."],
    ["Talks with the U.S. continue. Gains followed.", "Talks with the U.S. continue."],
    ["Ties with the U.K. grow. More soon.", "Ties with the U.K. grow."],
  ])("does not split inside an abbreviation: %s", (input, expected) => {
    expect(extractFirstSentence(input)).toBe(expected);
  });

  it("matches abbreviations without regard to case", () => {
    expect(extractFirstSentence("MR. LEE spoke. Next.")).toBe("MR. LEE spoke.");
  });

  it("does not split inside S'pore", () => {
    expect(extractFirstSentence("S'pore cuts fares for commuters. More details later.")).toBe(
      "S'pore cuts fares for commuters.",
    );
    expect(extractFirstSentence("Mr. Lee says S'pore is ready. Next up.")).toBe(
      "Mr. Lee says S'pore is ready.",
    );
  });

  it("ends a sentence on S'pore followed by a full stop", () => {
    expect(extractFirstSentence("Welcome to S'pore. Enjoy your stay.")).toBe("Welcome to S'pore.");
  });

  it("does not split on single-letter initials", () => {
    expect(extractFirstSentence("J. K. Rowling visited S'pore. Fans cheered.")).toBe(
      "J. K. Rowling visited S'pore.",
    );
  });

  it("separates sentences that a feed joined without whitespace", () => {
    expect(separateRunOnSentences("save time and money.However, its use drew reactions.")).toBe(
      "save time and money. However, its use drew reactions.",
    );
    expect(separateRunOnSentences("on Wednesday (Dec 9).Most vendors agreed.")).toBe(
      "on Wednesday (Dec 9). Most vendors agreed.",
    );
    expect(separateRunOnSentences("he said.\u201cWe are ready,\u201d she said.\u201dThen")).toBe(
      "he said. \u201cWe are ready,\u201d she said.\u201d Then",
    );
    expect(separateRunOnSentences("Is it open?Yes.")).toBe("Is it open? Yes.");
    expect(separateRunOnSentences('MFA said on Tuesday."The strikes must stop."')).toBe(
      'MFA said on Tuesday. "The strikes must stop."',
    );
    expect(separateRunOnSentences('He said "we are ready."Then he left.')).toBe(
      'He said "we are ready." Then he left.',
    );
  });

  it("leaves abbreviations, decimals, domains and spaced text unchanged", () => {
    for (const text of [
      "The U.S.Army arrived.",
      "Prices rose 3.5 per cent.",
      "Visit asiaone.com today.",
      "First one. Second one.",
      "S$1.50 per item.",
    ]) {
      expect(separateRunOnSentences(text)).toBe(text);
    }
  });

  it("finds the first sentence of run-on paragraphs once they are separated", () => {
    expect(
      extractFirstSentence(
        separateRunOnSentences("Vendors saved money.However, its use drew reactions.Most agreed."),
      ),
    ).toBe("Vendors saved money.");
  });

  it("does not split on decimal numbers", () => {
    expect(extractFirstSentence("Inflation hit 3.5 per cent in May. Analysts agree.")).toBe(
      "Inflation hit 3.5 per cent in May.",
    );
    expect(extractFirstSentence("GDP grew 0.5% in Q1. Next.")).toBe("GDP grew 0.5% in Q1.");
  });

  it("does not split when the next word is lowercase", () => {
    expect(extractFirstSentence("It cost approx. five dollars. Cheap.")).toBe(
      "It cost approx. five dollars.",
    );
  });

  it("includes a closing double quote after the full stop", () => {
    expect(extractFirstSentence('He said "We are done." Then he left.')).toBe(
      'He said "We are done."',
    );
  });

  it("includes a closing curly quote after the full stop", () => {
    expect(extractFirstSentence("She said \u201cNo way.\u201d Others disagreed.")).toBe(
      "She said \u201cNo way.\u201d",
    );
  });

  it("includes a closing bracket after the full stop", () => {
    expect(extractFirstSentence("It ended (finally.) Next began.")).toBe("It ended (finally.)");
  });

  it("handles a question inside quotes", () => {
    expect(extractFirstSentence('"Why now?" he asked. Nobody replied.')).toBe('"Why now?" he asked.');
  });

  it("handles an ellipsis followed by a new sentence", () => {
    expect(extractFirstSentence("Wait... Then it began.")).toBe("Wait...");
  });

  it("handles a sentence that ends at the end of the text", () => {
    expect(extractFirstSentence("Ends here.")).toBe("Ends here.");
  });

  it("does not split on a URL or domain name", () => {
    expect(extractFirstSentence("See straitstimes.com for more. Thanks.")).toBe(
      "See straitstimes.com for more.",
    );
  });
});

describe("toUtcIso", () => {
  it("returns null for null, undefined and empty input", () => {
    expect(toUtcIso(null)).toBeNull();
    expect(toUtcIso(undefined)).toBeNull();
    expect(toUtcIso("")).toBeNull();
    expect(toUtcIso("   ")).toBeNull();
  });

  it("returns null for invalid input", () => {
    expect(toUtcIso("not a date")).toBeNull();
    expect(toUtcIso("2026-13-45T99:99:99Z")).toBeNull();
    expect(toUtcIso("Tue, 99 Foo 2026 25:61:61 +0000")).toBeNull();
  });

  it("converts an RFC-2822 timestamp with a positive offset to UTC", () => {
    expect(toUtcIso("Tue, 16 Dec 2026 10:30:00 +0800")).toBe("2026-12-16T02:30:00Z");
  });

  it("converts an RFC-2822 timestamp with a negative offset to UTC", () => {
    expect(toUtcIso("Tue, 16 Dec 2026 10:30:00 -0500")).toBe("2026-12-16T15:30:00Z");
  });

  it("rolls the date over when the offset crosses midnight", () => {
    expect(toUtcIso("Wed, 01 Jan 2025 02:00:00 +0800")).toBe("2024-12-31T18:00:00Z");
    expect(toUtcIso("Tue, 31 Dec 2024 23:00:00 -0300")).toBe("2025-01-01T02:00:00Z");
  });

  it("accepts the GMT and UT zone names", () => {
    expect(toUtcIso("Tue, 16 Dec 2026 10:30:00 GMT")).toBe("2026-12-16T10:30:00Z");
    expect(toUtcIso("Tue, 16 Dec 2026 10:30:00 +0000")).toBe("2026-12-16T10:30:00Z");
  });

  it("converts ISO-8601 timestamps with offsets to UTC", () => {
    expect(toUtcIso("2026-12-16T10:30:00+08:00")).toBe("2026-12-16T02:30:00Z");
    expect(toUtcIso("2026-12-16T10:30:00-05:00")).toBe("2026-12-16T15:30:00Z");
  });

  it("keeps an ISO-8601 UTC timestamp", () => {
    expect(toUtcIso("2026-12-16T10:30:00Z")).toBe("2026-12-16T10:30:00Z");
  });

  it("removes fractional seconds", () => {
    expect(toUtcIso("2026-12-16T10:30:00.789Z")).toBe("2026-12-16T10:30:00Z");
  });

  it("treats an ISO-8601 timestamp without an offset as UTC", () => {
    expect(toUtcIso("2026-12-16T10:30:00")).toBe("2026-12-16T10:30:00Z");
    expect(toUtcIso("2026-12-16 10:30:00")).toBe("2026-12-16T10:30:00Z");
    expect(toUtcIso("2026-12-16T10:30")).toBe("2026-12-16T10:30:00Z");
  });

  it("treats a date without a time as midnight UTC", () => {
    expect(toUtcIso("2026-12-16")).toBe("2026-12-16T00:00:00Z");
  });

  it("ignores surrounding whitespace", () => {
    expect(toUtcIso("  2026-12-16T10:30:00Z \n")).toBe("2026-12-16T10:30:00Z");
  });

  it("always matches the strict schema pattern", () => {
    const pattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
    for (const input of [
      "Tue, 16 Dec 2026 10:30:00 +0800",
      "2026-12-16T10:30:00.123+08:00",
      "2026-12-16",
    ]) {
      expect(toUtcIso(input)).toMatch(pattern);
    }
  });
});

describe("buildUserAgent", () => {
  const base = "OverprintSG/0.1 (+https://github.com/foldaway/overprint-sg)";

  it("returns the base value when no contact is given", () => {
    expect(buildUserAgent()).toBe(base);
  });

  it("returns the base value for an undefined contact", () => {
    expect(buildUserAgent(undefined)).toBe(base);
  });

  it("returns the base value for an empty or blank contact", () => {
    expect(buildUserAgent("")).toBe(base);
    expect(buildUserAgent("   \t ")).toBe(base);
  });

  it("appends a trimmed contact", () => {
    expect(buildUserAgent("  ops@example.com ")).toBe(
      "OverprintSG/0.1 (+https://github.com/foldaway/overprint-sg; ops@example.com)",
    );
  });
});
