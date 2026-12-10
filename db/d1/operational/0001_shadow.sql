-- Operational shadow. Do not publish or write authoritative drafts from these tables.
CREATE TABLE IF NOT EXISTS drafts_shadow (
  id TEXT PRIMARY KEY NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  source_update_time TEXT NOT NULL,
  source_create_time TEXT NOT NULL,
  account_id TEXT GENERATED ALWAYS AS (json_extract(payload_json,'$.target_account_id')) VIRTUAL,
  status TEXT GENERATED ALWAYS AS (json_extract(payload_json,'$.status')) VIRTUAL,
  character_version INTEGER GENERATED ALWAYS AS (json_extract(payload_json,'$.character_version')) VIRTUAL,
  created_at TEXT GENERATED ALWAYS AS (json_extract(payload_json,'$.created_at')) VIRTUAL
);
CREATE INDEX IF NOT EXISTS idx_drafts_queue ON drafts_shadow(account_id,status,character_version,created_at,id);
CREATE TABLE IF NOT EXISTS migration_runs (
  id TEXT PRIMARY KEY, collection_name TEXT NOT NULL, started_at TEXT NOT NULL,
  finished_at TEXT, source_count INTEGER, verified_count INTEGER, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule_accounts_shadow (
  id TEXT PRIMARY KEY, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), captured_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS publish_receipts_shadow (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, source_draft_id TEXT, platform_post_id TEXT,
  created_at TEXT NOT NULL, text TEXT NOT NULL, source_update_time TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_publish_receipts_recent ON publish_receipts_shadow(account_id,created_at DESC,id);
CREATE INDEX IF NOT EXISTS idx_publish_receipts_draft ON publish_receipts_shadow(source_draft_id);
