import { RECORD_SCHEMA_VERSION, type NewsRecord } from "@overprint/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.js";
import worker from "../src/index.js";
import { createTestD1, type TestD1Database } from "./d1-helper.js";

class NoopSpan implements Span {
  get isTraced(): boolean {
    return false;
  }
  spanContext(): TracingSpanContext {
    return { traceId: "", spanId: "", traceFlags: 0 };
  }
  setAttribute(): this {
    return this;
  }
  setAttributes(): this {
    return this;
  }
  recordException(): void {}
  updateName(): this {
    return this;
  }
  setStatus(): this {
    return this;
  }
  end(): void {}
  addLink(): this {
    return this;
  }
  addLinks(): this {
    return this;
  }
}

function createStubExecutionContext(): {
  ctx: ExecutionContext;
  waitUntilPromises: Promise<unknown>[];
} {
  const waitUntilPromises: Promise<unknown>[] = [];
  const noopSpan = new NoopSpan();
  const ctx: ExecutionContext = {
    waitUntil(promise: Promise<unknown>) {
      waitUntilPromises.push(promise);
    },
    passThroughOnException() {},
    exports: {},
    props: undefined,
    mapVirtualHost() {
      return "";
    },
    tracing: {
      enterSpan(_name, callback, ...args) {
        return callback(noopSpan, ...args);
      },
      startActiveSpan(_name, callback, ...args) {
        return callback(noopSpan, ...args);
      },
      startSpan() {
        return noopSpan;
      },
      getActiveSpan() {
        return undefined;
      },
      withActiveSpan(_span, callback, ...args) {
        return callback(...args);
      },
      Span: NoopSpan,
    },
    abort() {},
  };

  return { ctx, waitUntilPromises };
}

describe("scraping-worker handlers and D1 schema", () => {
  let db: TestD1Database;
  let env: Env;

  beforeEach(() => {
    db = createTestD1();
    env = { DB: db };
  });

  afterEach(() => {
    db.close();
  });

  it("returns HTTP 200 JSON { ok: true } for GET /health", async () => {
    const { ctx } = createStubExecutionContext();
    const request = new Request("https://scraper.overprint.sg/health", {
      method: "GET",
    });

    const response = await worker.fetch(request, env, ctx);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("returns HTTP 404 for unknown routes and non-GET /health requests", async () => {
    const { ctx } = createStubExecutionContext();

    const unknownRouteResponse = await worker.fetch(
      new Request("https://scraper.overprint.sg/unknown"),
      env,
      ctx,
    );
    expect(unknownRouteResponse.status).toBe(404);

    const postHealthResponse = await worker.fetch(
      new Request("https://scraper.overprint.sg/health", { method: "POST" }),
      env,
      ctx,
    );
    expect(postHealthResponse.status).toBe(404);
  });

  it("runs ingestion and the alert check through ctx.waitUntil on the scheduled trigger", async () => {
    // Never hit the live feeds: every request answers 503, so each feed fails in isolation.
    const fetchStub = vi.fn(() => Promise.resolve(new Response("", { status: 503 })));
    vi.stubGlobal("fetch", fetchStub);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { ctx, waitUntilPromises } = createStubExecutionContext();
      const controller: ScheduledController = {
        scheduledTime: Date.parse("2026-12-16T01:00:00Z"),
        cron: "0 * * * *",
        noRetry() {},
      };

      await expect(
        worker.scheduled(controller, env, ctx),
      ).resolves.toBeUndefined();
      expect(waitUntilPromises).toHaveLength(1);
      await expect(Promise.all(waitUntilPromises)).resolves.toBeDefined();

      expect(fetchStub).toHaveBeenCalledTimes(7);
      // The empty database triggers the missing-data warning; no webhook URL is configured.
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("applies schema.sql with records table and required indexes", async () => {
    const objects = await db
      .prepare(
        "SELECT type, name FROM sqlite_master WHERE tbl_name = ? ORDER BY type, name",
      )
      .bind("records")
      .all<{ type: string; name: string }>();

    expect(objects.success).toBe(true);
    expect(objects.results).toEqual(
      expect.arrayContaining([
        { type: "table", name: "records" },
        { type: "index", name: "idx_records_source_fetched_at" },
        { type: "index", name: "idx_records_updated_at" },
      ]),
    );
  });

  it("inserts and queries records using prepare/bind/run/first/all, batch, and exec", async () => {
    const sample: NewsRecord = {
      id: "0123456789abcdef0123456789abcdef01234567",
      native_id: "6638896",
      source: "cna",
      sections: ["singapore", "business"],
      subsection: "courts-crime",
      format: "news",
      url: "https://www.channelnewsasia.com/singapore/example-story-6638896",
      title: "Example CNA Singapore story",
      standfirst: "One-line summary from the RSS feed.",
      published_at: "2026-12-16T00:15:00Z",
      fetched_at: "2026-12-16T01:00:00Z",
      schema_version: RECORD_SCHEMA_VERSION,
    };
    const updatedAt = "2026-12-16T01:00:00Z";

    const insertResult = await db
      .prepare(
        `INSERT INTO records (
          id, native_id, source, sections, subsection, format,
          url, title, standfirst, published_at, fetched_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        sample.id,
        sample.native_id,
        sample.source,
        JSON.stringify(sample.sections),
        sample.subsection,
        sample.format,
        sample.url,
        sample.title,
        sample.standfirst,
        sample.published_at,
        sample.fetched_at,
        updatedAt,
      )
      .run();

    expect(insertResult.success).toBe(true);
    expect(insertResult.meta.changes).toBe(1);

    const fetched = await db
      .prepare("SELECT * FROM records WHERE id = ?")
      .bind(sample.id)
      .first<Record<string, unknown>>();

    expect(fetched).toEqual({
      id: sample.id,
      native_id: sample.native_id,
      source: sample.source,
      sections: JSON.stringify(sample.sections),
      subsection: sample.subsection,
      format: sample.format,
      url: sample.url,
      title: sample.title,
      standfirst: sample.standfirst,
      published_at: sample.published_at,
      fetched_at: sample.fetched_at,
      updated_at: updatedAt,
      schema_version: 1,
    });

    const missing = await db
      .prepare("SELECT * FROM records WHERE id = ?")
      .bind("ffffffffffffffffffffffffffffffffffffffff")
      .first();
    expect(missing).toBeNull();

    const batchInsertStmt = db.prepare(
      `INSERT INTO records (
        id, native_id, source, sections, subsection, format,
        url, title, standfirst, published_at, fetched_at, updated_at, schema_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const batchResults = await db.batch([
      batchInsertStmt.bind(
        "abcdef0123456789abcdef0123456789abcdef01",
        null,
        "mothership",
        JSON.stringify(["singapore"]),
        null,
        "news",
        "https://mothership.sg/2026/12/example-item/",
        "Mothership example headline",
        "Mothership og:description summary.",
        null,
        "2026-12-16T02:00:00Z",
        "2026-12-16T02:00:00Z",
        RECORD_SCHEMA_VERSION,
      ),
      db
        .prepare("SELECT id, source FROM records ORDER BY fetched_at ASC")
        .bind(),
    ]);

    expect(batchResults).toHaveLength(2);
    expect(batchResults[0]?.meta.changes).toBe(1);
    expect(batchResults[1]?.results).toEqual([
      { id: sample.id, source: "cna" },
      {
        id: "abcdef0123456789abcdef0123456789abcdef01",
        source: "mothership",
      },
    ]);

    const execResult = await db.exec(
      "UPDATE records SET updated_at = '2026-12-16T03:00:00Z' WHERE source = 'cna';",
    );
    expect(execResult.count).toBe(1);

    const count = await db
      .prepare("SELECT COUNT(*) AS total FROM records")
      .first<number>("total");
    expect(count).toBe(2);
  });
});
