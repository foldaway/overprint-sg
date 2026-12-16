/**
 * Minimal zero-DOM XML scanning helpers shared by the RSS and sitemap parsers.
 *
 * The scanner only uses `indexOf` and sticky regular expressions, so it is cheap on the
 * Workers Free CPU budget and has no Node-only imports. It is NOT a validating XML parser:
 * it assumes the feeds are well formed and it never builds a tree.
 */

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  ndash: "–",
  mdash: "—",
  hellip: "…",
};

const ENTITY_PATTERN = /&(?:#(\d{1,8})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]*));/gi;
const CDATA_OPEN = "<![CDATA[";
const CDATA_CLOSE = "]]>";

function decodeCodePoint(codePoint: number, original: string): string {
  const isValid =
    codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff);
  return isValid ? String.fromCodePoint(codePoint) : original;
}

/**
 * Decode numeric and common named entities exactly once.
 * Unknown or invalid entities are left unchanged. Tags are never touched.
 */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) {
    return text;
  }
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
 * Text value of an element's inner XML: `<![CDATA[...]]>` sections are copied literally,
 * the text around them has its entities decoded once. The result is trimmed.
 */
export function readXmlText(inner: string): string {
  if (!inner.includes(CDATA_OPEN)) {
    return decodeEntities(inner).trim();
  }
  let result = "";
  let position = 0;
  for (;;) {
    const start = inner.indexOf(CDATA_OPEN, position);
    if (start === -1) {
      result += decodeEntities(inner.slice(position));
      break;
    }
    result += decodeEntities(inner.slice(position, start));
    const end = inner.indexOf(CDATA_CLOSE, start + CDATA_OPEN.length);
    if (end === -1) {
      result += inner.slice(start + CDATA_OPEN.length);
      break;
    }
    result += inner.slice(start + CDATA_OPEN.length, end);
    position = end + CDATA_CLOSE.length;
  }
  return result.trim();
}

/** One element found by the scanner. `inner` is the raw, still-encoded content. */
export interface XmlElement {
  readonly name: string;
  readonly inner: string;
  /** Index just after the closing tag, so callers can continue scanning from here. */
  readonly end: number;
}

const TAG_NAME = /[^\s/>]+/y;
const TAG_REST = /(?:[^>"']|"[^"]*"|'[^']*')*>/y;
const WHITESPACE = /\s/;

interface OpenTag {
  readonly name: string;
  readonly contentStart: number;
  readonly selfClosing: boolean;
}

function readOpenTag(xml: string, lessThan: number): OpenTag | null {
  TAG_NAME.lastIndex = lessThan + 1;
  const name = TAG_NAME.exec(xml);
  if (name === null) {
    return null;
  }
  TAG_REST.lastIndex = TAG_NAME.lastIndex;
  if (TAG_REST.exec(xml) === null) {
    return null;
  }
  const contentStart = TAG_REST.lastIndex;
  return { name: name[0], contentStart, selfClosing: xml.charCodeAt(contentStart - 2) === 47 };
}

/** Find `</name>` after `from`, jumping over CDATA sections so their text is never matched. */
function findClose(
  xml: string,
  name: string,
  from: number,
): { innerEnd: number; end: number } | null {
  const closeTag = `</${name}`;
  let position = from;
  for (;;) {
    const close = xml.indexOf(closeTag, position);
    if (close === -1) {
      return null;
    }
    const cdata = xml.indexOf(CDATA_OPEN, position);
    if (cdata !== -1 && cdata < close) {
      const cdataEnd = xml.indexOf(CDATA_CLOSE, cdata + CDATA_OPEN.length);
      if (cdataEnd === -1) {
        return null;
      }
      position = cdataEnd + CDATA_CLOSE.length;
      continue;
    }
    const after = xml.charAt(close + closeTag.length);
    const greaterThan = xml.indexOf(">", close);
    if (greaterThan === -1) {
      return null;
    }
    if (after !== ">" && !WHITESPACE.test(after)) {
      position = close + closeTag.length;
      continue;
    }
    return { innerEnd: close, end: greaterThan + 1 };
  }
}

/**
 * Every element called `name` anywhere in `xml`, in document order (no nesting support:
 * after a match the scan continues after its closing tag).
 */
export function* findElements(xml: string, name: string): Generator<XmlElement> {
  const needle = `<${name}`;
  let position = 0;
  while (position < xml.length) {
    const start = xml.indexOf(needle, position);
    if (start === -1) {
      return;
    }
    const boundary = xml.charAt(start + needle.length);
    if (boundary !== ">" && boundary !== "/" && !WHITESPACE.test(boundary)) {
      position = start + needle.length;
      continue;
    }
    const open = readOpenTag(xml, start);
    if (open === null) {
      position = start + needle.length;
      continue;
    }
    if (open.selfClosing) {
      yield { name, inner: "", end: open.contentStart };
      position = open.contentStart;
      continue;
    }
    const close = findClose(xml, name, open.contentStart);
    if (close === null) {
      return;
    }
    yield { name, inner: xml.slice(open.contentStart, close.innerEnd), end: close.end };
    position = close.end;
  }
}

/**
 * Direct child elements of `parentInner`, in order. Comments, processing instructions and
 * stray CDATA are skipped. Each child's whole subtree is jumped over using its closing tag, so
 * the content of large children (for example `<content:encoded>`) is located but never
 * decoded, copied into a result or scanned for tags.
 */
export function* childElements(
  parentInner: string,
  wanted?: ReadonlySet<string>,
): Generator<XmlElement> {
  let position = 0;
  while (position < parentInner.length) {
    const lessThan = parentInner.indexOf("<", position);
    if (lessThan === -1) {
      return;
    }
    if (parentInner.startsWith("<!--", lessThan)) {
      const commentEnd = parentInner.indexOf("-->", lessThan + 4);
      if (commentEnd === -1) {
        return;
      }
      position = commentEnd + 3;
      continue;
    }
    if (parentInner.startsWith(CDATA_OPEN, lessThan)) {
      const cdataEnd = parentInner.indexOf(CDATA_CLOSE, lessThan + CDATA_OPEN.length);
      if (cdataEnd === -1) {
        return;
      }
      position = cdataEnd + CDATA_CLOSE.length;
      continue;
    }
    const next = parentInner.charAt(lessThan + 1);
    if (next === "/" || next === "?" || next === "!" || next === "") {
      const greaterThan = parentInner.indexOf(">", lessThan);
      if (greaterThan === -1) {
        return;
      }
      position = greaterThan + 1;
      continue;
    }
    const open = readOpenTag(parentInner, lessThan);
    if (open === null) {
      position = lessThan + 1;
      continue;
    }
    if (open.selfClosing) {
      position = open.contentStart;
      continue;
    }
    const close = findClose(parentInner, open.name, open.contentStart);
    if (close === null) {
      return;
    }
    position = close.end;
    if (wanted === undefined || wanted.has(open.name)) {
      yield {
        name: open.name,
        inner: parentInner.slice(open.contentStart, close.innerEnd),
        end: close.end,
      };
    }
  }
}
