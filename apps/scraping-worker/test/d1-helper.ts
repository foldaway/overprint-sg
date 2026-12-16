import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const SCHEMA_SQL_PATH = fileURLToPath(
  new URL("../schema.sql", import.meta.url).href,
);

function toSqlInputValue(value: unknown): SQLInputValue {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  throw new TypeError(`Unsupported D1 bind parameter type: ${typeof value}`);
}

function toPlainRow<T>(row: unknown): T {
  return { ...(row as Record<string, unknown>) } as T;
}

function createD1Meta(
  duration: number,
  overrides: Partial<D1Meta> = {},
): D1Meta & Record<string, unknown> {
  return {
    duration,
    size_after: 0,
    rows_read: 0,
    rows_written: 0,
    last_row_id: 0,
    changed_db: false,
    changes: 0,
    ...overrides,
  };
}

class SqliteD1PreparedStatement implements D1PreparedStatement {
  private readonly sqlite: DatabaseSync;
  private readonly query: string;
  private readonly params: readonly SQLInputValue[];

  constructor(
    sqlite: DatabaseSync,
    query: string,
    params: readonly SQLInputValue[] = [],
  ) {
    this.sqlite = sqlite;
    this.query = query;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(
      this.sqlite,
      this.query,
      values.map(toSqlInputValue),
    );
  }

  first<T = unknown>(colName: string): Promise<T | null>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  async first<T = Record<string, unknown>>(
    colName?: string,
  ): Promise<T | null> {
    const stmt = this.sqlite.prepare(this.query);
    const row = stmt.get(...this.params);
    if (row === undefined) {
      return null;
    }
    const plain = toPlainRow<Record<string, unknown>>(row);
    if (colName !== undefined) {
      const value = plain[colName];
      return value === undefined ? null : (value as T);
    }
    return plain as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }

  raw<T = unknown[]>(options: {
    columnNames: true;
  }): Promise<[string[], ...T[]]>;
  raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw<T = unknown[]>(options?: {
    columnNames?: boolean;
  }): Promise<[string[], ...T[]] | T[]> {
    const stmt = this.sqlite.prepare(this.query);
    const columns = stmt.columns().map((col) => col.name);
    const rows = stmt
      .all(...this.params)
      .map((row) => columns.map((col) => row[col]) as T);
    if (options?.columnNames) {
      return [columns, ...rows];
    }
    return rows;
  }

  executeSync<T = Record<string, unknown>>(): D1Result<T> {
    const start = performance.now();
    const stmt = this.sqlite.prepare(this.query);
    const hasColumns = stmt.columns().length > 0;

    if (hasColumns) {
      const rawRows = stmt.all(...this.params);
      const results = rawRows.map((row) => toPlainRow<T>(row));
      const duration = performance.now() - start;
      return {
        results,
        success: true,
        meta: createD1Meta(duration, {
          rows_read: results.length,
        }),
      };
    }

    const info = stmt.run(...this.params);
    const duration = performance.now() - start;
    const changes = Number(info.changes);
    const lastRowId = Number(info.lastInsertRowid);
    return {
      results: [],
      success: true,
      meta: createD1Meta(duration, {
        rows_written: changes,
        last_row_id: lastRowId,
        changed_db: changes > 0,
        changes,
      }),
    };
  }
}

export interface TestD1Database extends D1Database {
  close(): void;
}

class SqliteD1Database implements TestD1Database {
  private readonly sqlite: DatabaseSync;

  constructor(sqlite: DatabaseSync) {
    this.sqlite = sqlite;
  }

  prepare(query: string): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.sqlite, query);
  }

  async batch<T = unknown>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    this.sqlite.exec("BEGIN");
    try {
      const results: D1Result<T>[] = [];
      for (const stmt of statements) {
        if (stmt instanceof SqliteD1PreparedStatement) {
          results.push(stmt.executeSync<T>());
        } else {
          results.push(await stmt.all<T>());
        }
      }
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(query: string): Promise<D1ExecResult> {
    const start = performance.now();
    this.sqlite.exec(query);
    const duration = performance.now() - start;
    const count = query
      .split(";")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0).length;
    return { count, duration };
  }

  withSession(
    constraintOrBookmark?: D1SessionBookmark | D1SessionConstraint,
  ): D1DatabaseSession {
    void constraintOrBookmark;
    return {
      prepare: (query: string) => this.prepare(query),
      batch: <T = unknown>(statements: D1PreparedStatement[]) =>
        this.batch<T>(statements),
      getBookmark: () => null,
    };
  }

  async dump(): Promise<ArrayBuffer> {
    return new ArrayBuffer(0);
  }

  close(): void {
    this.sqlite.close();
  }
}

export interface CreateTestD1Options {
  applySchema?: boolean;
}

export function createTestD1(
  options: CreateTestD1Options = {},
): TestD1Database {
  const { applySchema = true } = options;
  const sqlite = new DatabaseSync(":memory:");
  if (applySchema) {
    const schemaSql = readFileSync(SCHEMA_SQL_PATH, "utf8");
    sqlite.exec(schemaSql);
  }
  return new SqliteD1Database(sqlite);
}

export const createTestD1Database = createTestD1;
