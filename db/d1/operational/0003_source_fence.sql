-- Source-side mutation fencing and idempotent snapshot admission.
CREATE TABLE IF NOT EXISTS publisher_source_clock (
  id INTEGER PRIMARY KEY CHECK(id=1), generation INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO publisher_source_clock(id,generation) VALUES(1,0);
CREATE TABLE IF NOT EXISTS publisher_source_mutations (
  id TEXT PRIMARY KEY, account_id TEXT, draft_id TEXT,
  opened_at_ms INTEGER NOT NULL, closed_at_ms INTEGER
);
CREATE TABLE IF NOT EXISTS publisher_snapshots (
  id TEXT PRIMARY KEY, generation INTEGER NOT NULL, captured_at TEXT NOT NULL,
  account_count INTEGER NOT NULL, draft_count INTEGER NOT NULL, receipt_count INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS publisher_snapshot_guard BEFORE INSERT ON publisher_snapshots
WHEN NEW.generation<>(SELECT generation FROM publisher_source_clock WHERE id=1)
 OR EXISTS(SELECT 1 FROM publisher_source_mutations WHERE closed_at_ms IS NULL)
BEGIN SELECT RAISE(ABORT,'source_snapshot_raced_mutation'); END;
CREATE TRIGGER IF NOT EXISTS publisher_mutation_guard BEFORE INSERT ON publisher_source_mutations
WHEN NEW.draft_id IS NOT NULL AND (
  EXISTS(SELECT 1 FROM publisher_drafts WHERE id=NEW.draft_id AND state IN ('claimed','publishing','ambiguous','published'))
  OR EXISTS(SELECT 1 FROM publisher_receipts WHERE draft_id=NEW.draft_id)
)
BEGIN SELECT RAISE(ABORT,'draft_owned_by_publisher'); END;
CREATE TRIGGER IF NOT EXISTS publisher_mutation_apply AFTER INSERT ON publisher_source_mutations
BEGIN
  UPDATE publisher_source_clock SET generation=generation+1 WHERE id=1;
  UPDATE publisher_accounts SET dirty=1 WHERE NEW.account_id IS NULL OR id=NEW.account_id;
END;
