/**
 * Building blocks that site files combine. Each helper returns a value or a
 * hook for `SourceConfig`, so a site file only lists what is different about
 * that site.
 */
import { cleanText, extractFirstSentence, separateRunOnSentences } from "../normalise.js";
import type { FormatRule, ItemContext } from "./types.js";

/** Skip live blogs. Most outlets put `live-blog` in the URL. */
export const LIVE_BLOG = /live-blog/i;

/** `Commentary:` or `Opinion:` headline prefix. */
export const COMMENTARY_PREFIX_RULE: FormatRule = [/^(?:Commentary|Opinion)\s*:/i, "commentary"];

function execFresh(pattern: RegExp, input: string): RegExpExecArray | null {
  if (pattern.global || pattern.sticky) {
    pattern.lastIndex = 0;
  }
  return pattern.exec(input);
}

function firstCapture(pattern: RegExp, input: string): string | null {
  const match = execFresh(pattern, input);
  const value = (match?.[1] ?? match?.[0])?.trim();
  return value ? value : null;
}

/** `native_id` from the article URL (first capture group). */
export function nativeIdFromUrl(pattern: RegExp): (item: ItemContext) => string | null {
  return ({ url }) => firstCapture(pattern, url);
}

/** `native_id` from the RSS `<guid>` (first capture group). */
export function nativeIdFromGuid(pattern: RegExp): (item: ItemContext) => string | null {
  return ({ guid }) => (guid === null ? null : firstCapture(pattern, guid));
}

/**
 * `subsection` from a URL path segment (first capture group, lowercased).
 * A trailing slash is removed first, so a two-segment `/section/<slug>/`
 * path is never read as `/section/<sub>/`.
 */
export function subsectionFromUrl(pattern: RegExp): (item: ItemContext) => string | null {
  return ({ url }) => {
    const match = execFresh(pattern, url.replace(/\/+$/, ""));
    const subsection = match?.[1]?.trim().toLowerCase();
    return subsection ? subsection : null;
  };
}

function slugify(label: string): string | null {
  const slug = cleanText(label)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? null : slug;
}

/** `subsection` from the first non-empty RSS `<category>`, in kebab case. */
export function subsectionFromFirstCategory({ categories }: ItemContext): string | null {
  for (const category of categories) {
    const slug = slugify(category);
    if (slug !== null) {
      return slug;
    }
  }
  return null;
}

/** Standfirst for feeds that carry the full article: keep the first sentence only. */
export function firstSentence(cleanedDescription: string): string {
  return extractFirstSentence(cleanedDescription);
}

/**
 * Like `firstSentence`, for feeds that also join paragraphs without a space
 * ("money.However").
 */
export function firstSentenceOfRunOnText(cleanedDescription: string): string {
  return extractFirstSentence(separateRunOnSentences(cleanedDescription));
}
