/**
 * Pure normalisation helpers for the scraping worker.
 *
 * Every helper is side-effect free and uses only APIs that exist in both
 * Cloudflare Workers and Node 24 (`URL`, `Date`, Web Crypto).
 */

const USER_AGENT_BASE = "OverprintSG/0.1";
const USER_AGENT_REPO_URL = "https://github.com/foldaway/overprint-sg";

/**
 * Canonical form of an article URL: `https` scheme, lowercase host, original
 * path, no query string and no fragment.
 *
 * `http` is upgraded to `https` because feeds mix the two for the same
 * article (AsiaOne), and the record `id` is a hash of this URL. Every
 * configured outlet serves its articles over HTTPS.
 *
 * @throws {TypeError} when `rawUrl` is not a valid HTTP(S) URL.
 */
export function canonicaliseUrl(rawUrl: string): string {
  const url = new URL(rawUrl.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError(`Unsupported URL protocol: ${url.protocol}`);
  }
  if (url.protocol === "http:") {
    url.protocol = "https:";
    if (url.port === "443") {
      url.port = "";
    }
  }
  url.search = "";
  url.hash = "";
  return url.toString();
}

/** Lowercase 40-character hexadecimal SHA-1 digest of the canonical URL. */
export async function computeRecordId(canonicalUrl: string): Promise<string> {
  const data = new TextEncoder().encode(canonicalUrl);
  const digest = await crypto.subtle.digest("SHA-1", data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: "\u00a0",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
};

/** Tags that separate words: replaced by a space so neighbouring words do not fuse. */
const SPACING_TAG_PATTERN =
  /<\/?(?:br|hr|p|div|section|article|header|footer|blockquote|pre|ul|ol|li|dl|dt|dd|table|thead|tbody|tfoot|tr|td|th|h[1-6])\b[^>]*>/gi;
const NON_CONTENT_PATTERN = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
const ANY_TAG_PATTERN = /<\/?[a-z][^>]*>/gi;
const ENTITY_PATTERN = /&(?:#(\d{1,8})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]*));/gi;

function decodeCodePoint(codePoint: number, original: string): string {
  const isValid =
    codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff);
  return isValid ? String.fromCodePoint(codePoint) : original;
}

function decodeEntities(text: string): string {
  return text.replace(
    ENTITY_PATTERN,
    (match, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (decimal !== undefined) {
        return decodeCodePoint(Number.parseInt(decimal, 10), match);
      }
      if (hex !== undefined) {
        return decodeCodePoint(Number.parseInt(hex, 16), match);
      }
      return NAMED_ENTITIES[name!.toLowerCase()] ?? match;
    },
  );
}

/**
 * Convert an HTML fragment (or plain text) into single-line plain text:
 * strips tags, decodes entities, collapses whitespace and trims.
 * Unknown or invalid entities are left unchanged.
 */
export function cleanText(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) {
    return "";
  }
  const withoutMarkup = raw
    .replace(COMMENT_PATTERN, "")
    .replace(NON_CONTENT_PATTERN, " ")
    .replace(SPACING_TAG_PATTERN, " ")
    .replace(ANY_TAG_PATTERN, "");
  // Decode after stripping so that an encoded "&lt;b&gt;" stays as literal text.
  // `\s` also matches U+00A0 (from `&nbsp;`), so non-breaking spaces become plain spaces here.
  return decodeEntities(withoutMarkup).replace(/\s+/g, " ").trim();
}

/** Abbreviations (lowercase, with trailing period) that never end a sentence. */
const NON_TERMINAL_ABBREVIATIONS: ReadonlySet<string> = new Set([
  "mr.",
  "ms.",
  "mrs.",
  "dr.",
  "st.",
  "govt.",
  "prof.",
  "co.",
  "ltd.",
  "inc.",
  "no.",
  "e.g.",
  "i.e.",
  "u.s.",
  "u.k.",
]);

/** Sentence punctuation, optional closing quotes or brackets, then whitespace or end of text. */
const SENTENCE_END_PATTERN = /[.!?]+["'\u2019\u201d)\]]*(?=\s|$)/g;
const LEADING_OPENERS_PATTERN = /^["'\u2018\u201c([]+/;
const SINGLE_INITIAL_PATTERN = /^[a-z]\.$/i;

function isAbbreviationEnd(text: string, matchIndex: number): boolean {
  const lastWord = /(\S*)$/.exec(text.slice(0, matchIndex))![1]!;
  const token = `${lastWord}.`.replace(LEADING_OPENERS_PATTERN, "");
  return NON_TERMINAL_ABBREVIATIONS.has(token.toLowerCase()) || SINGLE_INITIAL_PATTERN.test(token);
}

function startsWithLowercase(text: string): boolean {
  const next = /^\s*(\S)/.exec(text)?.[1];
  return next !== undefined && next !== next.toUpperCase();
}

/**
 * First sentence of `text`, including its closing punctuation and quotes.
 *
 * A period does not end a sentence when it belongs to a known abbreviation
 * (`Mr.`, `Govt.`, `U.S.`, ...), a single-letter initial, or a decimal number.
 * Any terminator followed by a lowercase word is also not a boundary.
 * Without a sentence end the whole text is returned.
 */
export function extractFirstSentence(text: string): string {
  const normalised = text.replace(/\s+/g, " ").trim();
  for (const match of normalised.matchAll(SENTENCE_END_PATTERN)) {
    const end = match.index + match[0].length;
    const isSinglePeriod = match[0].replace(/["'\u2019\u201d)\]]+$/, "") === ".";
    if (isSinglePeriod && isAbbreviationEnd(normalised, match.index)) {
      continue;
    }
    if (startsWithLowercase(normalised.slice(end))) {
      continue;
    }
    return normalised.slice(0, end);
  }
  return normalised;
}

/**
 * Sentence end glued to the next sentence: a lowercase letter, digit or
 * closing bracket, sentence punctuation, optional closing quotes, then an
 * (optionally quoted) uppercase letter with no space in between.
 * Requiring a lowercase letter or digit before the punctuation leaves
 * all-capital abbreviations such as "U.S.Army" alone.
 */
const RUN_ON_SENTENCE_PATTERN =
  /([a-z0-9)\]%][.!?]+)(["'\u2019\u201d)\]]*)(?=["'\u2018\u201c]?[A-Z])/g;

function countStraightDoubleQuotes(text: string): number {
  return text.split('"').length - 1;
}

/**
 * Insert a space between sentences that a feed joined without whitespace
 * (AsiaOne joins its paragraphs as "money.However"), so that
 * `extractFirstSentence` can find the first sentence end.
 *
 * A straight `"` after the punctuation is ambiguous. It closes a quote when
 * an odd number of `"` come before it; otherwise it opens the next sentence
 * and the space goes before it.
 */
export function separateRunOnSentences(text: string): string {
  return text.replace(
    RUN_ON_SENTENCE_PATTERN,
    (_match, end: string, closers: string, offset: number) => {
      if (closers.endsWith('"')) {
        const before = text.slice(0, offset + end.length + closers.length - 1);
        if (countStraightDoubleQuotes(before) % 2 === 0) {
          return `${end}${closers.slice(0, -1)} "`;
        }
      }
      return `${end}${closers} `;
    },
  );
}

const ISO_WITHOUT_ZONE_PATTERN = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
const STRICT_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * Parse an RFC-2822 or ISO-8601 timestamp into `YYYY-MM-DDTHH:MM:SSZ` (UTC).
 * ISO timestamps without an offset are treated as UTC.
 * Returns `null` for missing, empty, or unparseable input.
 */
export function toUtcIso(dateInput: string | null | undefined): string | null {
  const trimmed = dateInput?.trim();
  if (!trimmed) {
    return null;
  }
  const parseable = ISO_WITHOUT_ZONE_PATTERN.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  const time = Date.parse(parseable);
  if (Number.isNaN(time)) {
    return null;
  }
  const iso = new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");
  // Rejects years outside 0000-9999, which toISOString renders as +/-YYYYYY.
  return STRICT_UTC_PATTERN.test(iso) ? iso : null;
}

/** `User-Agent` header value, with an optional contact string appended. */
export function buildUserAgent(contact?: string): string {
  const trimmedContact = contact?.trim();
  return trimmedContact
    ? `${USER_AGENT_BASE} (+${USER_AGENT_REPO_URL}; ${trimmedContact})`
    : `${USER_AGENT_BASE} (+${USER_AGENT_REPO_URL})`;
}
