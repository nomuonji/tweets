-- Separate, append-only research records. Independent of publisher and generic migration authority.
CREATE TABLE IF NOT EXISTS account_evidence (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('observation','analysis')),
  platform TEXT NOT NULL,
  handle TEXT NOT NULL,
  account_id TEXT,
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json))
);
CREATE INDEX IF NOT EXISTS account_evidence_subject ON account_evidence(platform,handle,kind,observed_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS account_evidence_kind ON account_evidence(kind,observed_at DESC,id DESC);
