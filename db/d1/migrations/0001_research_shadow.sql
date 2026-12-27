-- Research shadow only. Firestore remains authoritative.
-- Store original documents losslessly; generated columns avoid duplicate payloads.
-- Legacy/missing fields remain nullable so the migration can preserve rejected evidence.
CREATE TABLE IF NOT EXISTS external_posts (
  id TEXT PRIMARY KEY NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  source_update_time TEXT NOT NULL,
  fetched_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.fetched_at')) VIRTUAL,
  search_keyword TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.search_keyword')) VIRTUAL
);
CREATE TABLE IF NOT EXISTS external_post_observations (
  id TEXT PRIMARY KEY NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  source_update_time TEXT NOT NULL,
  external_post_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.external_post_id')) VIRTUAL,
  fetched_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.fetched_at')) VIRTUAL,
  discovery_origin TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.discovery_origin')) VIRTUAL,
  target_account_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.target_account_id')) VIRTUAL,
  discovery_query_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.discovery_query_id')) VIRTUAL
);
-- Deliberately no FK: preserve historical orphan receipts for parity/audit.
-- Collector writes and conflict/hash validation are not enabled in this pilot.
CREATE INDEX IF NOT EXISTS idx_research_post_receipt ON external_post_observations(external_post_id, fetched_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_research_origin_receipt ON external_post_observations(discovery_origin, target_account_id, fetched_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_research_query_receipt ON external_post_observations(discovery_query_id, fetched_at DESC, id);
