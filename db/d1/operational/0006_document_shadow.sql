-- Lossless, private copy of the remaining Firestore document graph.
-- This table is not a live writer or a publication authority.
CREATE TABLE IF NOT EXISTS document_shadow (
  collection_path TEXT NOT NULL,
  id TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256)=64),
  source_update_time TEXT NOT NULL,
  source_create_time TEXT NOT NULL,
  PRIMARY KEY(collection_path,id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS document_migration_pages (
  run_id TEXT NOT NULL,
  collection_path TEXT NOT NULL,
  page_id TEXT NOT NULL,
  copied_at TEXT NOT NULL,
  source_count INTEGER NOT NULL,
  verified_count INTEGER NOT NULL,
  PRIMARY KEY(run_id,collection_path,page_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS document_migration_manifest (
  run_id TEXT NOT NULL,
  collection_path TEXT NOT NULL,
  source_count INTEGER NOT NULL,
  verified_count INTEGER NOT NULL,
  completed_at TEXT NOT NULL,
  PRIMARY KEY(run_id,collection_path)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS document_migration_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('running','verified','partial')),
  source_count INTEGER NOT NULL DEFAULT 0,
  verified_count INTEGER NOT NULL DEFAULT 0,
  collection_count INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail_json))
);
