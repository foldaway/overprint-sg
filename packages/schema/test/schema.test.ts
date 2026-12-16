import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import { renderTypes } from "../scripts/generate-types.mjs";
import {
  NEWS_FORMATS,
  NEWS_SOURCES,
  type NewsRecord,
  RECORD_SCHEMA_VERSION,
} from "../src/index.js";

const schemaPath = fileURLToPath(
  new URL("../record.schema.json", import.meta.url),
);
const indexTsPath = fileURLToPath(new URL("../src/index.ts", import.meta.url));

const recordSchema = JSON.parse(readFileSync(schemaPath, "utf8")) as Record<
  string,
  unknown
>;

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateRecord = ajv.compile(recordSchema);

function makeValidRecord(overrides: Partial<NewsRecord> = {}): NewsRecord {
  return {
    id: "0123456789abcdef0123456789abcdef01234567",
    native_id: "6638896",
    source: "cna",
    sections: ["singapore", "business"],
    subsection: "courts-crime",
    format: "news",
    url: "https://www.channelnewsasia.com/singapore/example-story-6638896",
    title: "Example headline from Singapore news feed",
    standfirst: "One-line summary of the article.",
    published_at: "2026-12-08T13:11:55Z",
    fetched_at: "2026-12-08T14:00:03Z",
    schema_version: RECORD_SCHEMA_VERSION,
    ...overrides,
  };
}

describe("record.schema.json validation", () => {
  it("accepts a complete valid record", () => {
    const record = makeValidRecord();
    expect(validateRecord(record)).toBe(true);
  });

  it("accepts nullable fields set to null and an empty standfirst", () => {
    const record = makeValidRecord({
      native_id: null,
      subsection: null,
      standfirst: "",
      published_at: null,
    });
    expect(validateRecord(record)).toBe(true);
  });

  it("accepts fractional UTC seconds and http URLs", () => {
    const record = makeValidRecord({
      url: "http://example.com/news/story",
      published_at: "2026-12-08T13:11:55.482Z",
      fetched_at: "2026-12-08T14:00:03.001234Z",
    });
    expect(validateRecord(record)).toBe(true);
  });

  it("accepts every allowed source and format", () => {
    for (const source of NEWS_SOURCES) {
      expect(validateRecord(makeValidRecord({ source }))).toBe(true);
    }
    for (const format of NEWS_FORMATS) {
      expect(validateRecord(makeValidRecord({ format }))).toBe(true);
    }
  });

  it.each([
    ["too short", "0123456789abcdef0123456789abcdef0123456"],
    ["too long", "0123456789abcdef0123456789abcdef012345678"],
    ["uppercase hex", "0123456789ABCDEF0123456789ABCDEF01234567"],
    ["non-hex characters", "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"],
    ["empty string", ""],
  ])("rejects invalid id (%s)", (_label, id) => {
    expect(validateRecord({ ...makeValidRecord(), id })).toBe(false);
  });

  it("rejects invalid source and format values", () => {
    expect(validateRecord({ ...makeValidRecord(), source: "reuters" })).toBe(
      false,
    );
    expect(validateRecord({ ...makeValidRecord(), source: "" })).toBe(false);
    expect(validateRecord({ ...makeValidRecord(), format: "live-blog" })).toBe(
      false,
    );
    expect(validateRecord({ ...makeValidRecord(), format: "" })).toBe(false);
  });

  it("rejects empty, duplicate, or blank sections", () => {
    expect(validateRecord({ ...makeValidRecord(), sections: [] })).toBe(false);
    expect(
      validateRecord({
        ...makeValidRecord(),
        sections: ["singapore", "singapore"],
      }),
    ).toBe(false);
    expect(validateRecord({ ...makeValidRecord(), sections: [""] })).toBe(
      false,
    );
  });

  it("rejects empty title and null standfirst", () => {
    expect(validateRecord({ ...makeValidRecord(), title: "" })).toBe(false);
    expect(validateRecord({ ...makeValidRecord(), standfirst: null })).toBe(
      false,
    );
  });

  it.each([
    ["ftp scheme", "ftp://example.com/article"],
    ["relative path", "/singapore/article"],
    ["missing scheme", "www.straitstimes.com/singapore/story"],
    ["empty string", ""],
  ])("rejects invalid url (%s)", (_label, url) => {
    expect(validateRecord({ ...makeValidRecord(), url })).toBe(false);
  });

  it.each([
    ["non-UTC offset", "2026-12-08T21:11:55+08:00"],
    ["space separator", "2026-12-08 13:11:55Z"],
    ["missing Z suffix", "2026-12-08T13:11:55"],
    ["date only", "2026-12-08"],
    ["empty string", ""],
  ])("rejects invalid UTC timestamps (%s)", (_label, timestamp) => {
    expect(
      validateRecord({ ...makeValidRecord(), published_at: timestamp }),
    ).toBe(false);
    expect(
      validateRecord({ ...makeValidRecord(), fetched_at: timestamp }),
    ).toBe(false);
  });

  it("rejects null fetched_at", () => {
    expect(validateRecord({ ...makeValidRecord(), fetched_at: null })).toBe(
      false,
    );
  });

  it.each([
    "id",
    "native_id",
    "source",
    "sections",
    "subsection",
    "format",
    "url",
    "title",
    "standfirst",
    "published_at",
    "fetched_at",
    "schema_version",
  ] as const)("rejects record missing required field %s", (field) => {
    const candidate: Record<string, unknown> = { ...makeValidRecord() };
    delete candidate[field];
    expect(validateRecord(candidate)).toBe(false);
  });

  it("rejects additional properties", () => {
    expect(
      validateRecord({
        ...makeValidRecord(),
        extra_field: "not-allowed",
      }),
    ).toBe(false);
  });

  it.each([0, 2, "1", 1.5, null])(
    "rejects invalid schema_version (%s)",
    (version) => {
      expect(
        validateRecord({
          ...makeValidRecord(),
          schema_version: version,
        }),
      ).toBe(false);
    },
  );
});

describe("generated TypeScript types drift check", () => {
  it("matches committed src/index.ts byte-for-byte", () => {
    const committed = readFileSync(indexTsPath, "utf8");
    const generated = renderTypes(recordSchema);
    expect(generated).toBe(committed);
  });

  it("exports runtime constants aligned with record.schema.json", () => {
    const properties = recordSchema.properties as {
      source: { enum: string[] };
      format: { enum: string[] };
      schema_version: { const: number };
    };
    expect(NEWS_SOURCES).toEqual(properties.source.enum);
    expect(NEWS_FORMATS).toEqual(properties.format.enum);
    expect(RECORD_SCHEMA_VERSION).toBe(properties.schema_version.const);
  });
});
