-- Staged document transaction engine for the remaining application data.
-- The mode stays shadow until source parity, projections and all writers pass.
CREATE TABLE IF NOT EXISTS data_store_control (
 id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL CHECK(mode IN ('shadow','active','paused')),
 epoch INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO data_store_control VALUES(1,'shadow',1,'1970-01-01T00:00:00Z');
CREATE TABLE IF NOT EXISTS data_documents (
 collection_path TEXT NOT NULL, id TEXT NOT NULL,
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
 revision TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY(collection_path,id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS data_collection_versions (
 collection_path TEXT PRIMARY KEY, generation INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS data_document_insert_version AFTER INSERT ON data_documents
BEGIN INSERT INTO data_collection_versions VALUES(NEW.collection_path,1)
 ON CONFLICT(collection_path) DO UPDATE SET generation=generation+1; END;
CREATE TRIGGER IF NOT EXISTS data_document_update_version AFTER UPDATE ON data_documents
BEGIN INSERT INTO data_collection_versions VALUES(NEW.collection_path,1)
 ON CONFLICT(collection_path) DO UPDATE SET generation=generation+1; END;
CREATE TRIGGER IF NOT EXISTS data_document_delete_version AFTER DELETE ON data_documents
BEGIN INSERT INTO data_collection_versions VALUES(OLD.collection_path,1)
 ON CONFLICT(collection_path) DO UPDATE SET generation=generation+1; END;
CREATE INDEX IF NOT EXISTS idx_data_account ON data_documents(collection_path,json_extract(payload_json,'$.account_id'),id);
CREATE INDEX IF NOT EXISTS idx_data_target_account ON data_documents(collection_path,json_extract(payload_json,'$.target_account_id'),id);
CREATE INDEX IF NOT EXISTS idx_data_updated ON data_documents(collection_path,json_extract(payload_json,'$.updated_at'),id);
CREATE INDEX IF NOT EXISTS idx_data_created ON data_documents(collection_path,json_extract(payload_json,'$.created_at'),id);
CREATE INDEX IF NOT EXISTS idx_data_fetched ON data_documents(collection_path,json_extract(payload_json,'$.fetched_at'),id);
CREATE INDEX IF NOT EXISTS idx_data_status ON data_documents(collection_path,json_extract(payload_json,'$.status'),id);
CREATE TABLE IF NOT EXISTS data_commit_guards (
 id TEXT PRIMARY KEY, epoch INTEGER NOT NULL, checks_json TEXT NOT NULL CHECK(json_valid(checks_json)),
 mutations_json TEXT NOT NULL CHECK(json_valid(mutations_json))
);
CREATE TABLE IF NOT EXISTS data_commit_receipts (
 id TEXT PRIMARY KEY, digest TEXT NOT NULL CHECK(length(digest)=64), epoch INTEGER NOT NULL,
 committed_at TEXT NOT NULL, mutation_count INTEGER NOT NULL
);
-- Collection generations guard query phantoms, including empty results.
-- Document revision checks guard individual reads and write preconditions.
CREATE TRIGGER IF NOT EXISTS data_commit_guard BEFORE INSERT ON data_commit_guards
WHEN NOT EXISTS(SELECT 1 FROM data_store_control WHERE id=1 AND mode='active' AND epoch=NEW.epoch)
 OR EXISTS(
   SELECT 1 FROM json_each(NEW.checks_json,'$.collections') c
   WHERE COALESCE((SELECT generation FROM data_collection_versions WHERE collection_path=json_extract(c.value,'$.path')),0)<>json_extract(c.value,'$.generation')
 )
 OR EXISTS(
   SELECT 1 FROM json_each(NEW.checks_json,'$.documents') c
   WHERE (SELECT revision FROM data_documents WHERE collection_path=json_extract(c.value,'$.path') AND id=json_extract(c.value,'$.id')) IS NOT json_extract(c.value,'$.revision')
 )
 OR EXISTS(
   SELECT 1 FROM json_each(NEW.mutations_json) m
   WHERE (SELECT revision FROM data_documents WHERE collection_path=json_extract(m.value,'$.path') AND id=json_extract(m.value,'$.id')) IS NOT json_extract(m.value,'$.expectedRevision')
 )
BEGIN SELECT RAISE(ABORT,'data_transaction_conflict'); END;
-- Do not make the new engine an authority for publication tables until the
-- projection protocol is implemented and proven. This guard is intentional.
CREATE TRIGGER IF NOT EXISTS data_commit_operational_guard BEFORE INSERT ON data_commit_guards
WHEN EXISTS(SELECT 1 FROM json_each(NEW.mutations_json) m WHERE json_extract(m.value,'$.path') IN ('accounts','drafts','posts'))
BEGIN SELECT RAISE(ABORT,'data_operational_projection_not_ready'); END;
