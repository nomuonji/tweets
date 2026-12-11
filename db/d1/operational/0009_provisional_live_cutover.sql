-- Provisional D1 authority over the retained, incomplete migration snapshot.
-- Baseline is frozen at activation. Overlay/tombstones win over all legacy data.
CREATE TABLE IF NOT EXISTS data_deleted_documents (
 collection_path TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,deleted_at TEXT NOT NULL,
 PRIMARY KEY(collection_path,id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS data_cutover (
 id INTEGER PRIMARY KEY CHECK(id=1),activated_at TEXT NOT NULL,baseline_count INTEGER NOT NULL,
 parity_status TEXT NOT NULL CHECK(parity_status IN ('pending','verified'))
);
CREATE VIEW IF NOT EXISTS data_live_documents AS
 SELECT d.collection_path,d.id,d.payload_json,d.revision,d.created_at,d.updated_at
 FROM data_documents d WHERE d.collection_path NOT IN ('accounts','drafts')
 UNION ALL
 SELECT s.collection_path,s.id,s.payload_json,s.source_update_time,s.source_create_time,s.source_update_time
 FROM document_shadow s
 WHERE s.collection_path NOT IN ('accounts','drafts')
 AND NOT EXISTS(SELECT 1 FROM data_documents d WHERE d.collection_path=s.collection_path AND d.id=s.id)
 AND NOT EXISTS(SELECT 1 FROM data_deleted_documents d WHERE d.collection_path=s.collection_path AND d.id=s.id)
 UNION ALL
 SELECT 'accounts',a.id,
 json_set(json_patch(COALESCE(d.payload_json,s.payload_json,'{}'),a.account_json),
   '$.autoPostEnabled',json(CASE WHEN a.enabled=1 THEN 'true' ELSE 'false' END),
   '$.character_version',a.character_version,
   '$.lastPostExecutedAt',CASE WHEN a.last_slot_ms IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ',a.last_slot_ms/1000.0,'unixepoch') END,
   '$.__d1_publisher_box',a.credential_box,
   '$.__d1_envelope_revision',COALESCE(d.revision,s.source_update_time,a.source_revision)),
 COALESCE(d.revision,s.source_update_time,a.source_revision),
 COALESCE(d.created_at,s.source_create_time,json_extract(a.account_json,'$.created_at'),'1970-01-01T00:00:00Z'),
 COALESCE(d.updated_at,s.source_update_time,json_extract(a.account_json,'$.updated_at'),'1970-01-01T00:00:00Z')
 FROM publisher_accounts a LEFT JOIN document_shadow s ON s.collection_path='accounts' AND s.id=a.id
 LEFT JOIN data_documents d ON d.collection_path='accounts' AND d.id=a.id
 UNION ALL
 SELECT 'drafts',p.id,json_set(p.payload_json,'$.status',CASE WHEN p.state='ready' THEN CASE WHEN json_extract(p.payload_json,'$.status')='draft' THEN 'draft' ELSE 'scheduled' END WHEN p.state='failed' THEN 'failed' ELSE 'publishing' END),
 p.source_revision||':'||p.state,p.created_at,COALESCE(json_extract(p.payload_json,'$.updated_at'),p.created_at)
 FROM publisher_drafts p WHERE p.state NOT IN ('published','cancelled');
-- Once live, source imports are historical evidence only. New imports need a
-- separate reconciliation stage; neither updates nor removals may alter baseline.
CREATE TRIGGER IF NOT EXISTS data_freeze_shadow_insert BEFORE INSERT ON document_shadow
WHEN EXISTS(SELECT 1 FROM data_cutover WHERE id=1) BEGIN SELECT RAISE(ABORT,'data_baseline_frozen'); END;
CREATE TRIGGER IF NOT EXISTS data_freeze_shadow_update BEFORE UPDATE ON document_shadow
WHEN EXISTS(SELECT 1 FROM data_cutover WHERE id=1) BEGIN SELECT RAISE(ABORT,'data_baseline_frozen'); END;
CREATE TRIGGER IF NOT EXISTS data_freeze_shadow_delete BEFORE DELETE ON document_shadow
WHEN EXISTS(SELECT 1 FROM data_cutover WHERE id=1) BEGIN SELECT RAISE(ABORT,'data_baseline_frozen'); END;
-- The old Firestore snapshot and mutation fence cannot change D1 authority.
CREATE TRIGGER IF NOT EXISTS data_stop_legacy_snapshot BEFORE INSERT ON publisher_snapshots
WHEN EXISTS(SELECT 1 FROM data_cutover WHERE id=1) BEGIN SELECT RAISE(ABORT,'data_legacy_source_disabled'); END;
CREATE TRIGGER IF NOT EXISTS data_stop_legacy_mutation BEFORE INSERT ON publisher_source_mutations
WHEN EXISTS(SELECT 1 FROM data_cutover WHERE id=1) BEGIN SELECT RAISE(ABORT,'data_legacy_source_disabled'); END;
CREATE TRIGGER IF NOT EXISTS data_cutover_guard BEFORE INSERT ON data_cutover
WHEN NOT EXISTS(SELECT 1 FROM data_store_control WHERE id=1 AND mode='shadow')
 OR NOT EXISTS(SELECT 1 FROM publisher_control WHERE id=1 AND mode='active' AND source_fence_verified=1)
 OR EXISTS(SELECT 1 FROM publisher_source_mutations WHERE closed_at_ms IS NULL)
 OR EXISTS(SELECT 1 FROM publisher_accounts WHERE dirty=1)
 OR NEW.baseline_count<>(SELECT count(*) FROM document_shadow)
BEGIN SELECT RAISE(ABORT,'data_cutover_preconditions'); END;
CREATE TRIGGER IF NOT EXISTS data_cutover_apply AFTER INSERT ON data_cutover
BEGIN UPDATE data_store_control SET mode='active',epoch=epoch+1,updated_at=NEW.activated_at WHERE id=1; END;
-- Runtime reads/checks include publisher-side mutations, including claims,
-- publication receipt changes and token refreshes.
CREATE TRIGGER IF NOT EXISTS data_live_drafts_insert AFTER INSERT ON publisher_drafts
BEGIN INSERT INTO data_collection_versions VALUES('drafts',1) ON CONFLICT(collection_path) DO UPDATE SET generation=generation+1; END;
CREATE TRIGGER IF NOT EXISTS data_live_drafts_update AFTER UPDATE ON publisher_drafts
BEGIN INSERT INTO data_collection_versions VALUES('drafts',1) ON CONFLICT(collection_path) DO UPDATE SET generation=generation+1; END;
CREATE TRIGGER IF NOT EXISTS data_live_accounts_insert AFTER INSERT ON publisher_accounts
BEGIN INSERT INTO data_collection_versions VALUES('accounts',1) ON CONFLICT(collection_path) DO UPDATE SET generation=generation+1; END;
CREATE TRIGGER IF NOT EXISTS data_live_accounts_update AFTER UPDATE ON publisher_accounts
BEGIN INSERT INTO data_collection_versions VALUES('accounts',1) ON CONFLICT(collection_path) DO UPDATE SET generation=generation+1; END;
CREATE TRIGGER IF NOT EXISTS data_live_deleted_insert AFTER INSERT ON data_deleted_documents
BEGIN INSERT INTO data_collection_versions VALUES(NEW.collection_path,1) ON CONFLICT(collection_path) DO UPDATE SET generation=generation+1; END;
-- Project new scheduler receipts into the overlay in the same SQL transaction.
CREATE TRIGGER IF NOT EXISTS data_live_receipt AFTER INSERT ON publisher_receipts
WHEN NEW.post_json IS NOT NULL
BEGIN
 INSERT INTO data_documents(collection_path,id,payload_json,revision,created_at,updated_at)
 VALUES('posts',NEW.id,NEW.post_json,'publisher:'||NEW.id,
 COALESCE(json_extract(NEW.post_json,'$.created_at'),strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_ms/1000.0,'unixepoch')),
 strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_ms/1000.0,'unixepoch'))
 ON CONFLICT(collection_path,id) DO UPDATE SET payload_json=json_patch(data_documents.payload_json,excluded.payload_json),revision=excluded.revision,updated_at=excluded.updated_at;
END;
-- Seed already-published D1 receipts only; no bulk duplicate of 14k documents.
INSERT OR IGNORE INTO data_documents(collection_path,id,payload_json,revision,created_at,updated_at)
SELECT 'posts',id,post_json,'publisher:'||id,
 COALESCE(json_extract(post_json,'$.created_at'),strftime('%Y-%m-%dT%H:%M:%fZ',created_ms/1000.0,'unixepoch')),
 strftime('%Y-%m-%dT%H:%M:%fZ',created_ms/1000.0,'unixepoch')
FROM publisher_receipts WHERE post_json IS NOT NULL;
-- Keep the existing epoch, phantom and CAS checks, but compare live overlay.
DROP TRIGGER IF EXISTS data_commit_guard;
CREATE TRIGGER data_commit_guard BEFORE INSERT ON data_commit_guards
WHEN NOT EXISTS(SELECT 1 FROM data_store_control WHERE id=1 AND mode='active' AND epoch=NEW.epoch)
 OR EXISTS(SELECT 1 FROM json_each(NEW.checks_json,'$.collections') c WHERE
 COALESCE((SELECT generation FROM data_collection_versions WHERE collection_path=json_extract(c.value,'$.path')),0)<>json_extract(c.value,'$.generation'))
 OR EXISTS(SELECT 1 FROM json_each(NEW.checks_json,'$.documents') c WHERE
 (SELECT revision FROM data_live_documents WHERE collection_path=json_extract(c.value,'$.path') AND id=json_extract(c.value,'$.id')) IS NOT json_extract(c.value,'$.revision'))
 OR EXISTS(SELECT 1 FROM json_each(NEW.mutations_json) m WHERE
 (SELECT revision FROM data_live_documents WHERE collection_path=json_extract(m.value,'$.path') AND id=json_extract(m.value,'$.id')) IS NOT json_extract(m.value,'$.expectedRevision'))
BEGIN SELECT RAISE(ABORT,'data_transaction_conflict'); END;
DROP TRIGGER IF EXISTS data_commit_operational_guard;
-- Never resurrect a previously attempted/consumed draft. Existing account updates
-- require an encrypted envelope and cannot race in-flight publication.
CREATE TRIGGER data_commit_operational_guard BEFORE INSERT ON data_commit_guards
WHEN EXISTS(SELECT 1 FROM json_each(NEW.mutations_json) m WHERE
 (json_extract(m.value,'$.path')='accounts' AND (
   json_extract(m.value,'$.op')<>'set'
   OR NOT EXISTS(SELECT 1 FROM publisher_accounts a WHERE a.id=json_extract(m.value,'$.id') AND a.dirty=0
     AND json_extract(a.account_json,'$.platform')=json_extract(json_extract(m.value,'$.payload'),'$.platform'))
   OR EXISTS(SELECT 1 FROM publisher_attempts t WHERE t.account_id=json_extract(m.value,'$.id') AND t.phase IN ('claimed','publishing','ambiguous'))
   OR json_type(json_extract(m.value,'$.payload'),'$.__d1_account_credentials') IS NOT 'object'
   OR json_type(json_extract(m.value,'$.payload'),'$.token_meta') IS NOT NULL
   OR json_type(json_extract(m.value,'$.payload'),'$.credentials') IS NOT NULL
   OR COALESCE(json_extract(json_extract(m.value,'$.payload'),'$.character_version'),1)<1
   OR COALESCE(json_type(json_extract(m.value,'$.payload'),'$.autoPostEnabled'),'false') NOT IN ('true','false')
   OR (json_extract(json_extract(m.value,'$.payload'),'$.autoPostEnabled')=1 AND (
     json_extract(json_extract(m.value,'$.payload'),'$.platform') IS NOT 'threads'
     OR json_type(json_extract(m.value,'$.payload'),'$.__d1_publisher_box') IS NOT 'text'
     OR json_type(json_extract(m.value,'$.payload'),'$.postSchedule') IS NOT 'array'
   ))
 ))
 OR (json_extract(m.value,'$.path')='drafts' AND (
   EXISTS(SELECT 1 FROM publisher_attempts t WHERE t.draft_id=json_extract(m.value,'$.id'))
   OR EXISTS(SELECT 1 FROM publisher_receipts r WHERE r.draft_id=json_extract(m.value,'$.id'))
   OR EXISTS(SELECT 1 FROM publisher_drafts d WHERE d.id=json_extract(m.value,'$.id') AND d.state NOT IN ('ready','failed'))
   OR (json_extract(m.value,'$.op')='set' AND (
     EXISTS(SELECT 1 FROM publisher_drafts d WHERE d.id=json_extract(m.value,'$.id') AND d.account_id IS NOT json_extract(json_extract(m.value,'$.payload'),'$.target_account_id'))
     OR NOT EXISTS(SELECT 1 FROM publisher_accounts a WHERE a.id=json_extract(json_extract(m.value,'$.payload'),'$.target_account_id')
       AND a.dirty=0 AND a.character_version=json_extract(json_extract(m.value,'$.payload'),'$.character_version')
       AND json_extract(a.account_json,'$.platform')=json_extract(json_extract(m.value,'$.payload'),'$.target_platform'))
     OR json_extract(json_extract(m.value,'$.payload'),'$.id') IS NOT json_extract(m.value,'$.id')
     OR COALESCE(json_extract(json_extract(m.value,'$.payload'),'$.status'),'') NOT IN ('draft','scheduled','failed')
     OR json_type(json_extract(m.value,'$.payload'),'$.text') IS NOT 'text'
     OR json_type(json_extract(m.value,'$.payload'),'$.created_at') IS NOT 'text'
   ))
 )))
BEGIN SELECT RAISE(ABORT,'data_operational_projection_not_ready'); END;
-- Within the same commit as the reviewed harness consumption, create/update
-- actual publisher drafts. Delete becomes cancellation; no queue resurrection.
CREATE TRIGGER IF NOT EXISTS data_live_draft_mutation AFTER INSERT ON data_commit_guards
BEGIN
 UPDATE publisher_accounts SET
 account_json=json_set(account_json,
   '$.handle',json_extract(json_extract(m.value,'$.payload'),'$.handle'),
   '$.display_name',json_extract(json_extract(m.value,'$.payload'),'$.display_name'),
   '$.connected',json(CASE WHEN json_extract(json_extract(m.value,'$.payload'),'$.connected')=1 THEN 'true' ELSE 'false' END),
   '$.scopes',json(COALESCE(json_extract(json_extract(m.value,'$.payload'),'$.scopes'),'[]')),
   '$.postSchedule',json(COALESCE(json_extract(json_extract(m.value,'$.payload'),'$.postSchedule'),'[]')),
   '$.autoPostEnabled',json(CASE WHEN json_extract(json_extract(m.value,'$.payload'),'$.autoPostEnabled')=1 THEN 'true' ELSE 'false' END),
   '$.discoveryEnabled',json(CASE WHEN COALESCE(json_extract(json_extract(m.value,'$.payload'),'$.discoveryEnabled'),json_extract(json_extract(m.value,'$.payload'),'$.autoPostEnabled'),0)=1 THEN 'true' ELSE 'false' END),
   '$.character_version',COALESCE(json_extract(json_extract(m.value,'$.payload'),'$.character_version'),1),
   '$.updated_at',json_extract(json_extract(m.value,'$.payload'),'$.updated_at'),
   '$.credentialUpdatedMs',COALESCE(json_extract(json_extract(m.value,'$.payload'),'$.__d1_credential_updated_ms'),0),
   '$.credentialExpiresMs',json_extract(json_extract(m.value,'$.payload'),'$.__d1_credential_expires_ms')),
 credential_box=json_extract(json_extract(m.value,'$.payload'),'$.__d1_publisher_box'),
 character_version=COALESCE(json_extract(json_extract(m.value,'$.payload'),'$.character_version'),1),
 enabled=COALESCE(json_extract(json_extract(m.value,'$.payload'),'$.autoPostEnabled'),0),source_revision=NEW.id
 FROM json_each(NEW.mutations_json) m
 WHERE json_extract(m.value,'$.path')='accounts' AND json_extract(m.value,'$.op')='set' AND publisher_accounts.id=json_extract(m.value,'$.id');
 UPDATE publisher_drafts SET state='cancelled' WHERE id IN (
 SELECT json_extract(value,'$.id') FROM json_each(NEW.mutations_json) WHERE json_extract(value,'$.path')='drafts' AND json_extract(value,'$.op')='delete');
 INSERT INTO publisher_drafts(id,account_id,payload_json,full_text,source_revision,character_version,created_at,eligible_after_ms,state)
 SELECT json_extract(m.value,'$.id'),json_extract(json_extract(m.value,'$.payload'),'$.target_account_id'),json_extract(m.value,'$.payload'),
 json_extract(json_extract(m.value,'$.payload'),'$.text')||COALESCE((SELECT ' '||group_concat(CASE WHEN substr(h.value,1,1)='#' THEN h.value ELSE '#'||h.value END,' ') FROM json_each(json_extract(m.value,'$.payload'),'$.hashtags') h HAVING count(*)>0),''),
 NEW.id,json_extract(json_extract(m.value,'$.payload'),'$.character_version'),json_extract(json_extract(m.value,'$.payload'),'$.created_at'),
 COALESCE(CAST((julianday(json_extract(json_extract(m.value,'$.payload'),'$.next_publish_attempt_at'))-2440587.5)*86400000 AS INTEGER),0),
 CASE WHEN json_extract(json_extract(m.value,'$.payload'),'$.status')='failed' THEN 'failed' ELSE 'ready' END
 FROM json_each(NEW.mutations_json) m WHERE json_extract(m.value,'$.path')='drafts' AND json_extract(m.value,'$.op')='set'
 ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id,payload_json=excluded.payload_json,full_text=excluded.full_text,source_revision=excluded.source_revision,character_version=excluded.character_version,created_at=excluded.created_at,eligible_after_ms=excluded.eligible_after_ms,state=excluded.state;
 INSERT INTO data_deleted_documents(collection_path,id,revision,deleted_at)
 SELECT json_extract(value,'$.path'),json_extract(value,'$.id'),NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM json_each(NEW.mutations_json)
 WHERE json_extract(value,'$.op')='delete' AND json_extract(value,'$.path') NOT IN ('accounts','drafts')
 ON CONFLICT(collection_path,id) DO UPDATE SET revision=excluded.revision,deleted_at=excluded.deleted_at;
 DELETE FROM data_deleted_documents WHERE EXISTS(SELECT 1 FROM json_each(NEW.mutations_json) m WHERE json_extract(m.value,'$.op')='set' AND json_extract(m.value,'$.path')=data_deleted_documents.collection_path AND json_extract(m.value,'$.id')=data_deleted_documents.id);
END;
