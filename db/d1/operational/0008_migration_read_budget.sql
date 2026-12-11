-- Migration-only daily reservation; deliberately separate from publication.
CREATE TABLE IF NOT EXISTS document_migration_budget (
  quota_day TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE,
  reserved_reads INTEGER NOT NULL CHECK(reserved_reads=5000),
  reserved_at TEXT NOT NULL
);
