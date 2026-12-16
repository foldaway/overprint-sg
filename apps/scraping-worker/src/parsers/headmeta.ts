import { decodeEntities } from "./xml.js";

/**
 * Metadata read from an article's `<head>`. Every value is entity-decoded, whitespace-collapsed
 * and trimmed; a missing or empty value is `null`. Timestamps are returned as written, so pass
 * `publishedTime` through `toUtcIso`.
 */
export interface HeadMeta {
  /**
   * Content of `og:title` ONLY. There is deliberately no `<title>` fallback: Mothership's
   * `<title>` carries a site suffix (`... - Mothership.SG - News from Singapore, Asia and
   * around the world`) that would pollute the headline text. `null` when `og:title` is absent.
   */
  readonly ogTitle: string | null;
  /** `og:description`, else `<meta name="description">`, else `null`. */
  readonly ogDescription: string | null;
  /** `href` of `<link rel="canonical">`. `null` when absent (as in the Mothership sample). */
  readonly canonicalUrl: string | null;
  /**
   * First of: `article:published_time`, JSON-LD `datePublished`, `og:updated_time`.
   * (`og:updated_time` is last because it is the least accurate publication date.)
   * `null` when none is present, as in the Mothership sample.
   */
  readonly publishedTime: string | null;
}

const HEAD_END_PATTERN = /<\/head\s*>/gi;
const COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
const SCRIPT_PATTERN = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi;
const TAG_PATTERN = /<(meta|link)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE_PATTERN = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const JSON_LD_TYPE_PATTERN = /\btype\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json')/i;
const DATE_PUBLISHED_PATTERN = /"datePublished"\s*:\s*"([^"]+)"/;

function normaliseValue(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const value = decodeEntities(raw).replace(/\s+/g, " ").trim();
  return value === "" ? null : value;
}

function parseAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of source.matchAll(ATTRIBUTE_PATTERN)) {
    const name = match[1]!.toLowerCase();
    if (!attributes.has(name)) {
      attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "");
    }
  }
  return attributes;
}

function findDatePublished(node: unknown, depth = 0): string | null {
  if (depth > 6 || node === null || typeof node !== "object") {
    return null;
  }
  if (Array.isArray(node)) {
    for (const entry of node) {
      const found = findDatePublished(entry, depth + 1);
      if (found !== null) {
        return found;
      }
    }
    return null;
  }
  const record = node as Record<string, unknown>;
  if (typeof record["datePublished"] === "string") {
    return record["datePublished"];
  }
  for (const value of Object.values(record)) {
    const found = findDatePublished(value, depth + 1);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

function readJsonLdDatePublished(scriptBody: string): string | null {
  try {
    return findDatePublished(JSON.parse(scriptBody));
  } catch {
    // Malformed JSON-LD is common; fall back to a plain pattern match.
    return DATE_PUBLISHED_PATTERN.exec(scriptBody)?.[1] ?? null;
  }
}

/**
 * Extract article metadata from an HTML document (or from just its `<head>`).
 *
 * Only the part before the first `</head>` is read. Attributes may appear in any order, use
 * single, double or no quotes, and tags may be self-closing or not. Both `property=` and
 * `name=` are accepted as the meta key, and keys are case-insensitive. The first occurrence of
 * a key wins. HTML comments and `<script>` bodies are ignored, except JSON-LD blocks which are
 * searched for `datePublished`.
 */
export function parseHeadMeta(html: string): HeadMeta {
  HEAD_END_PATTERN.lastIndex = 0;
  const headEnd = HEAD_END_PATTERN.exec(html);
  const head = (headEnd === null ? html : html.slice(0, headEnd.index)).replace(
    COMMENT_PATTERN,
    "",
  );

  let jsonLdDate: string | null = null;
  for (const script of head.matchAll(SCRIPT_PATTERN)) {
    if (JSON_LD_TYPE_PATTERN.test(script[1]!)) {
      jsonLdDate = normaliseValue(readJsonLdDatePublished(script[2]!));
      if (jsonLdDate !== null) {
        break;
      }
    }
  }
  const withoutScripts = head.replace(SCRIPT_PATTERN, " ");

  const metas = new Map<string, string>();
  let canonical: string | null = null;
  for (const match of withoutScripts.matchAll(TAG_PATTERN)) {
    const attributes = parseAttributes(match[2]!);
    if (match[1]!.toLowerCase() === "link") {
      const rel = attributes.get("rel")?.toLowerCase().split(/\s+/) ?? [];
      if (canonical === null && rel.includes("canonical")) {
        canonical = normaliseValue(attributes.get("href"));
      }
      continue;
    }
    const key = (attributes.get("property") ?? attributes.get("name"))?.trim().toLowerCase();
    const content = normaliseValue(attributes.get("content"));
    if (key !== undefined && content !== null && !metas.has(key)) {
      metas.set(key, content);
    }
  }

  return {
    ogTitle: metas.get("og:title") ?? null,
    ogDescription: metas.get("og:description") ?? metas.get("description") ?? null,
    canonicalUrl: canonical,
    publishedTime:
      metas.get("article:published_time") ??
      jsonLdDate ??
      metas.get("og:updated_time") ??
      null,
  };
}

/** Rewind this many characters before each search so a `</head>` split across chunks is found. */
const HEAD_END_OVERLAP = 16;

/**
 * Read the start of a response body as text, stopping as soon as `</head>` (any case) has been
 * seen. The returned string ends right after that closing tag, or holds at most `maxBytes`
 * bytes of body when no `</head>` shows up first.
 *
 * Chunks are decoded as UTF-8 while streaming. The stream is cancelled before returning (also
 * on errors), so the rest of the body is never downloaded or buffered. Returns `""` for a
 * response without a body.
 */
export async function readHeadHtml(response: Response, maxBytes = 65536): Promise<string> {
  if (response.body === null) {
    return "";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const headEnd = /<\/head\s*>/gi;
  let text = "";
  let bytesRead = 0;
  try {
    while (bytesRead < maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const chunk =
        value.byteLength > maxBytes - bytesRead
          ? value.subarray(0, maxBytes - bytesRead)
          : value;
      bytesRead += chunk.byteLength;
      const searchFrom = Math.max(0, text.length - HEAD_END_OVERLAP);
      text += decoder.decode(chunk, { stream: true });
      headEnd.lastIndex = searchFrom;
      const match = headEnd.exec(text);
      if (match !== null) {
        return text.slice(0, match.index + match[0].length);
      }
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
