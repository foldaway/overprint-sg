/**
 * Bearer-protected daily export endpoint (`GET /export?date=YYYY-MM-DD`).
 *
 * Returns all D1 records whose `updated_at` timestamp falls inside the requested
 * Singapore Time (`+08:00`) calendar day, formatted to match `record.schema.json`.
 *
 * Cloudflare Workers compatible: zero Node imports.
 */
import { RECORD_SCHEMA_VERSION, type NewsRecord } from "@overprint/schema";
import type { Env } from "./env.js";
import { toWholeSecondIso } from "./ingest.js";

const DAY_MS = 86_400_000;
const DATE_PARAM_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const STRICT_UTC_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export interface ExportResponseBody {
  date: string;
  count: number;
  records: NewsRecord[];
}

interface ExportRow {
  id: string;
  native_id: string | null;
  source: NewsRecord["source"];
  sections: string;
  subsection: string | null;
  format: NewsRecord["format"];
  url: string;
  title: string;
  standfirst: string;
  published_at: string | null;
  fetched_at: string;
  schema_version: number;
}

const EXPORT_QUERY = `SELECT
  id, native_id, source, sections, subsection, format,
  url, title, standfirst, published_at, fetched_at, schema_version
FROM records
WHERE updated_at >= ? AND updated_at < ?
ORDER BY COALESCE(published_at, fetched_at) ASC, id ASC`;

/**
 * Constant-time byte comparison over two `Uint8Array` buffers.
 *
 * Uses Cloudflare Workers' `crypto.subtle.timingSafeEqual` when present, and falls back to a
 * constant-time bitwise XOR accumulator in runtimes (such as Node Web Crypto) that omit it.
 * Never throws when buffer lengths differ.
 */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (left: ArrayBufferView, right: ArrayBufferView) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    if (a.byteLength !== b.byteLength) {
      subtle.timingSafeEqual(b, b);
      return false;
    }
    return subtle.timingSafeEqual(a, b);
  }

  let mismatch = a.byteLength === b.byteLength ? 0 : 1;
  for (let index = 0; index < b.byteLength; index += 1) {
    const leftByte = index < a.byteLength ? a[index]! : 0;
    const rightByte = b[index]!;
    mismatch |= leftByte ^ rightByte;
  }
  return mismatch === 0;
}

async function verifyBearerToken(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const providedBytes = encoder.encode(provided);
  const expectedBytes = encoder.encode(expected);
  const [providedDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", providedBytes),
    crypto.subtle.digest("SHA-256", expectedBytes),
  ]);
  const digestsMatch = timingSafeEqual(
    new Uint8Array(providedDigest),
    new Uint8Array(expectedDigest),
  );
  const bytesMatch = timingSafeEqual(providedBytes, expectedBytes);
  return digestsMatch && bytesMatch;
}

function extractBearerToken(authorizationHeader: string | null): string | null {
  if (authorizationHeader === null || !/^Bearer /i.test(authorizationHeader)) {
    return null;
  }
  const token = authorizationHeader.slice("Bearer ".length);
  return token.trim().length === 0 ? null : token;
}

/**
 * Validate `YYYY-MM-DD` as a real Gregorian calendar date and compute its `[startUtc, endUtc)`
 * half-open Singapore Time (`+08:00`) day window in whole-second UTC ISO-8601 format.
 */
export function computeSgtDayWindow(date: string): { startUtc: string; endUtc: string } | null {
  const match = DATE_PARAM_PATTERN.exec(date);
  if (match === null) {
    return null;
  }

  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);

  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    Number.isNaN(probe.getTime()) ||
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  const startMs = Date.parse(`${date}T00:00:00+08:00`);
  if (Number.isNaN(startMs)) {
    return null;
  }

  const startUtc = toWholeSecondIso(new Date(startMs));
  const endUtc = toWholeSecondIso(new Date(startMs + DAY_MS));
  if (!STRICT_UTC_ISO_PATTERN.test(startUtc) || !STRICT_UTC_ISO_PATTERN.test(endUtc)) {
    return null;
  }

  return { startUtc, endUtc };
}

function parseSectionsColumn(raw: string, id: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid sections JSON for record ${id}`);
  }
  if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === "string")) {
    throw new Error(`Non-string-array sections value for record ${id}`);
  }
  return parsed;
}

function rowToNewsRecord(row: ExportRow): NewsRecord {
  return {
    id: row.id,
    native_id: row.native_id ?? null,
    source: row.source,
    sections: parseSectionsColumn(row.sections, row.id),
    subsection: row.subsection ?? null,
    format: row.format,
    url: row.url,
    title: row.title,
    standfirst: row.standfirst,
    published_at: row.published_at ?? null,
    fetched_at: row.fetched_at,
    schema_version: RECORD_SCHEMA_VERSION,
  };
}

export async function handleExport(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return Response.json(
      { error: "Method Not Allowed" },
      { status: 405, headers: { Allow: "GET" } },
    );
  }

  const expectedToken = env.EXPORT_TOKEN;
  if (typeof expectedToken !== "string" || expectedToken.trim().length === 0) {
    return Response.json({ error: "Export token is not configured" }, { status: 500 });
  }

  const providedToken = extractBearerToken(request.headers.get("Authorization"));
  if (providedToken === null || !(await verifyBearerToken(providedToken, expectedToken))) {
    return Response.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
    );
  }

  const url = new URL(request.url);
  const dateParams = url.searchParams.getAll("date");
  if (dateParams.length !== 1) {
    return Response.json(
      { error: "Query parameter 'date' (YYYY-MM-DD) is required" },
      { status: 400 },
    );
  }

  const date = dateParams[0]!;
  const window = computeSgtDayWindow(date);
  if (window === null) {
    return Response.json(
      { error: "Invalid 'date' query parameter; expected valid calendar date YYYY-MM-DD" },
      { status: 400 },
    );
  }

  try {
    const result = await env.DB.prepare(EXPORT_QUERY)
      .bind(window.startUtc, window.endUtc)
      .all<ExportRow>();
    const records = result.results.map(rowToNewsRecord);
    const body: ExportResponseBody = {
      date,
      count: records.length,
      records,
    };
    return Response.json(body, { status: 200 });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "export.failed",
        date,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return Response.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
