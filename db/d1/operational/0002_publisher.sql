-- D1 publication authority. Disabled until an explicitly verified handover.
CREATE TABLE IF NOT EXISTS publisher_control (
  id INTEGER PRIMARY KEY CHECK(id=1),
  mode TEXT NOT NULL CHECK(mode IN ('shadow','active','paused')),
  epoch INTEGER NOT NULL DEFAULT 1,
  source_fence_verified INTEGER NOT NULL DEFAULT 0 CHECK(source_fence_verified IN (0,1)),
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO publisher_control(id,mode,updated_at) VALUES(1,'shadow','1970-01-01T00:00:00Z');
CREATE TRIGGER IF NOT EXISTS publisher_activation_guard
BEFORE UPDATE OF mode ON publisher_control
WHEN NEW.mode='active' AND (NEW.source_fence_verified<>1 OR
  NOT EXISTS(SELECT 1 FROM publisher_accounts WHERE enabled=1) OR
  EXISTS(SELECT 1 FROM publisher_accounts WHERE enabled=1 AND (credential_box IS NULL OR dirty<>0)))
BEGIN SELECT RAISE(ABORT,'publisher_activation_not_ready'); END;
CREATE TABLE IF NOT EXISTS publisher_accounts (
  id TEXT PRIMARY KEY,
  account_json TEXT NOT NULL CHECK(json_valid(account_json)),
  credential_box TEXT,
  source_revision TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  character_version INTEGER NOT NULL CHECK(character_version>0),
  last_slot_ms INTEGER,
  dirty INTEGER NOT NULL DEFAULT 0 CHECK(dirty IN (0,1))
);
CREATE TABLE IF NOT EXISTS publisher_drafts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES publisher_accounts(id),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  full_text TEXT NOT NULL,
  source_revision TEXT NOT NULL,
  character_version INTEGER NOT NULL CHECK(character_version>0),
  created_at TEXT NOT NULL,
  eligible_after_ms INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL CHECK(state IN ('ready','claimed','publishing','ambiguous','published','failed','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_publisher_queue ON publisher_drafts(account_id,state,character_version,created_at,id);
CREATE TABLE IF NOT EXISTS publisher_attempts (
  id TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES publisher_accounts(id),
  slot_ms INTEGER NOT NULL,
  draft_id TEXT NOT NULL UNIQUE REFERENCES publisher_drafts(id),
  phase TEXT NOT NULL CHECK(phase IN ('claimed','publishing','ambiguous','published','failed','cancelled')),
  lease_until_ms INTEGER NOT NULL,
  started_at_ms INTEGER NOT NULL,
  creation_id TEXT,
  last_error_kind TEXT,
  UNIQUE(account_id,slot_ms)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_publisher_single_inflight ON publisher_attempts(account_id) WHERE phase IN ('claimed','publishing','ambiguous');
CREATE TABLE IF NOT EXISTS publisher_receipts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  draft_id TEXT UNIQUE,
  attempt_id TEXT UNIQUE,
  full_text TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  post_json TEXT CHECK(post_json IS NULL OR json_valid(post_json))
);
CREATE INDEX IF NOT EXISTS idx_publisher_duplicate ON publisher_receipts(account_id,full_text,created_ms);
CREATE TABLE IF NOT EXISTS publisher_outbox (
  attempt_id TEXT PRIMARY KEY REFERENCES publisher_attempts(id),
  post_id TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  mirrored_at TEXT
);
-- A claim is accepted only against the live owner epoch, enabled clean account,
-- correct version, live draft, due slot, and recent-post duplicate boundary.
CREATE TRIGGER IF NOT EXISTS publisher_claim_guard BEFORE INSERT ON publisher_attempts
WHEN NOT EXISTS(
  SELECT 1 FROM publisher_control c JOIN publisher_accounts a ON a.id=NEW.account_id
  JOIN publisher_drafts d ON d.id=NEW.draft_id AND d.account_id=a.id
  WHERE c.id=1 AND c.mode='active' AND c.source_fence_verified=1 AND c.epoch=NEW.epoch
    AND a.enabled=1 AND a.dirty=0 AND a.credential_box IS NOT NULL AND d.state='ready'
    AND d.character_version=a.character_version AND d.eligible_after_ms<=NEW.started_at_ms
    AND NEW.phase='claimed' AND NEW.slot_ms<=NEW.started_at_ms
    AND NEW.slot_ms>=NEW.started_at_ms-21600000 AND (a.last_slot_ms IS NULL OR a.last_slot_ms<NEW.slot_ms)
    AND NOT EXISTS(SELECT 1 FROM publisher_receipts p WHERE p.draft_id=d.id OR
      (p.account_id=a.id AND p.full_text=d.full_text AND p.created_ms>NEW.started_at_ms-86400000))
)
BEGIN SELECT RAISE(ABORT,'publisher_claim_not_eligible'); END;
CREATE TRIGGER IF NOT EXISTS publisher_claim_apply AFTER INSERT ON publisher_attempts
BEGIN UPDATE publisher_drafts SET state='claimed' WHERE id=NEW.draft_id; END;
-- A durable pre-publish checkpoint is required before a remote publish request.
-- An ambiguous request cannot be returned to the ready queue automatically.
CREATE TRIGGER IF NOT EXISTS publisher_attempt_transition BEFORE UPDATE OF phase ON publisher_attempts
WHEN NOT (
  NEW.phase=OLD.phase OR
  (OLD.phase='claimed' AND NEW.phase IN ('publishing','failed','cancelled')) OR
  (OLD.phase='publishing' AND NEW.phase IN ('ambiguous','published')) OR
  (OLD.phase='ambiguous' AND NEW.phase='published')
)
BEGIN SELECT RAISE(ABORT,'invalid_publisher_transition'); END;
CREATE TRIGGER IF NOT EXISTS publisher_checkpoint_guard BEFORE UPDATE OF phase ON publisher_attempts
WHEN NEW.phase='publishing' AND OLD.phase='claimed' AND NOT EXISTS(
  SELECT 1 FROM publisher_control c JOIN publisher_accounts a ON a.id=OLD.account_id
  WHERE c.id=1 AND c.mode='active' AND c.epoch=OLD.epoch AND a.enabled=1 AND a.dirty=0
)
BEGIN SELECT RAISE(ABORT,'publisher_fence_changed'); END;
CREATE TRIGGER IF NOT EXISTS publisher_attempt_apply AFTER UPDATE OF phase ON publisher_attempts
BEGIN UPDATE publisher_drafts SET state=NEW.phase WHERE id=NEW.draft_id; END;
-- Finalization is one SQL statement plus trigger: receipt, cursor, consumed draft
-- and mirror event are committed together. A lost response is idempotently read back.
CREATE TRIGGER IF NOT EXISTS publisher_receipt_guard BEFORE INSERT ON publisher_receipts
WHEN NEW.attempt_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM publisher_attempts t JOIN publisher_drafts d ON d.id=t.draft_id
  WHERE t.id=NEW.attempt_id AND t.account_id=NEW.account_id AND t.draft_id=NEW.draft_id
    AND t.phase IN ('publishing','ambiguous') AND d.full_text=NEW.full_text AND NEW.post_json IS NOT NULL
)
BEGIN SELECT RAISE(ABORT,'invalid_publication_receipt'); END;
CREATE TRIGGER IF NOT EXISTS publisher_receipt_apply AFTER INSERT ON publisher_receipts
WHEN NEW.attempt_id IS NOT NULL
BEGIN
  UPDATE publisher_attempts SET phase='published' WHERE id=NEW.attempt_id;
  UPDATE publisher_accounts SET last_slot_ms=MAX(COALESCE(last_slot_ms,0),
    (SELECT slot_ms FROM publisher_attempts WHERE id=NEW.attempt_id)) WHERE id=NEW.account_id;
  INSERT INTO publisher_outbox(attempt_id,post_id,created_ms) VALUES(NEW.attempt_id,NEW.id,NEW.created_ms);
END;
