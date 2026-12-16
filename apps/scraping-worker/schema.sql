CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  native_id TEXT,
  source TEXT NOT NULL,
  sections TEXT NOT NULL,
  subsection TEXT,
  format TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  standfirst TEXT NOT NULL,
  published_at TEXT,
  fetched_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_records_updated_at
  ON records (updated_at);

CREATE INDEX IF NOT EXISTS idx_records_source_fetched_at
  ON records (source, fetched_at);
