-- Separate, append-only historical reconciliation evidence. Never a live writer.
CREATE TABLE IF NOT EXISTS reconciliation_tasks (
 kind TEXT NOT NULL CHECK(kind IN ('collection','parent','reverse')),
 path TEXT NOT NULL, cursor TEXT NOT NULL DEFAULT '',
 done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),
 PRIMARY KEY(kind,path)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_reconciliation_pending ON reconciliation_tasks(done,kind,path);
CREATE TABLE IF NOT EXISTS reconciliation_source (
 collection_path TEXT NOT NULL,id TEXT NOT NULL,
 source_revision TEXT,source_created TEXT,source_sha256 TEXT,
 baseline_revision TEXT,baseline_sha256 TEXT,
 overlay_revision TEXT,tombstone_revision TEXT,publisher_state TEXT,
 observed_at TEXT NOT NULL,
 PRIMARY KEY(collection_path,id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS reconciliation_absent (
 collection_path TEXT NOT NULL,id TEXT NOT NULL,
 baseline_revision TEXT NOT NULL,baseline_sha256 TEXT NOT NULL,
 observed_at TEXT NOT NULL,
 PRIMARY KEY(collection_path,id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS reconciliation_pages (
 id TEXT PRIMARY KEY,run_id TEXT NOT NULL,kind TEXT NOT NULL,path TEXT NOT NULL,
 expected_cursor TEXT NOT NULL,next_cursor TEXT NOT NULL,done INTEGER NOT NULL,
 observed_at TEXT NOT NULL,item_count INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS reconciliation_page_guard BEFORE INSERT ON reconciliation_pages
WHEN NOT EXISTS(SELECT 1 FROM reconciliation_tasks WHERE kind=NEW.kind AND path=NEW.path AND cursor=NEW.expected_cursor AND done=0)
 OR NOT EXISTS(SELECT 1 FROM data_cutover WHERE id=1 AND parity_status='pending')
BEGIN SELECT RAISE(ABORT,'reconciliation_cursor_conflict'); END;
-- A missing baseline path must still be enumerated against the source.
-- This initialization runs once, rather than rescanning the baseline per run.
CREATE TABLE IF NOT EXISTS reconciliation_init (id INTEGER PRIMARY KEY CHECK(id=1));
CREATE TRIGGER IF NOT EXISTS reconciliation_init_tasks AFTER INSERT ON reconciliation_init
BEGIN
 INSERT OR IGNORE INTO reconciliation_tasks(kind,path) VALUES('parent','');
 INSERT OR IGNORE INTO reconciliation_tasks(kind,path)
 SELECT 'collection',collection_path FROM document_shadow GROUP BY collection_path;
END;

-- An overlapping/reordered source page must not hide a changed source row.
CREATE TRIGGER IF NOT EXISTS reconciliation_source_conflict BEFORE INSERT ON reconciliation_source
WHEN EXISTS(SELECT 1 FROM reconciliation_source r WHERE r.collection_path=NEW.collection_path AND r.id=NEW.id
 AND (r.source_revision IS NOT NEW.source_revision OR r.source_created IS NOT NEW.source_created OR r.source_sha256 IS NOT NEW.source_sha256))
BEGIN SELECT RAISE(ABORT,'reconciliation_source_changed'); END;
