-- Replace the correlated UNION ALL view in CAS checks with exact indexed
-- primary-key probes. Keep epoch, collection generation, account and draft
-- projection, overlay precedence and tombstone semantics unchanged.
DROP TRIGGER IF EXISTS data_commit_guard;
CREATE TRIGGER data_commit_guard BEFORE INSERT ON data_commit_guards
WHEN NOT EXISTS(SELECT 1 FROM data_store_control WHERE id=1 AND mode='active' AND epoch=NEW.epoch)
 OR EXISTS(SELECT 1 FROM json_each(NEW.checks_json,'$.collections') c WHERE
 COALESCE((SELECT generation FROM data_collection_versions WHERE collection_path=json_extract(c.value,'$.path')),0)<>json_extract(c.value,'$.generation'))
 OR EXISTS(SELECT 1 FROM json_each(NEW.checks_json,'$.documents') c WHERE
 (CASE json_extract(c.value,'$.path')
 WHEN 'accounts' THEN (SELECT COALESCE(d.revision,s.source_update_time,a.source_revision)
   FROM publisher_accounts a
   LEFT JOIN data_documents d ON d.collection_path='accounts' AND d.id=a.id
   LEFT JOIN document_shadow s ON s.collection_path='accounts' AND s.id=a.id
   WHERE a.id=json_extract(c.value,'$.id'))
 WHEN 'drafts' THEN (SELECT source_revision||':'||state FROM publisher_drafts
   WHERE id=json_extract(c.value,'$.id') AND state NOT IN ('published','cancelled'))
 ELSE COALESCE(
   (SELECT revision FROM data_documents WHERE collection_path=json_extract(c.value,'$.path') AND id=json_extract(c.value,'$.id')),
   (SELECT s.source_update_time FROM document_shadow s WHERE s.collection_path=json_extract(c.value,'$.path') AND s.id=json_extract(c.value,'$.id')
    AND NOT EXISTS(SELECT 1 FROM data_deleted_documents t WHERE t.collection_path=s.collection_path AND t.id=s.id)))
 END) IS NOT json_extract(c.value,'$.revision'))
 OR EXISTS(SELECT 1 FROM json_each(NEW.mutations_json) m WHERE
 (CASE json_extract(m.value,'$.path')
 WHEN 'accounts' THEN (SELECT COALESCE(d.revision,s.source_update_time,a.source_revision)
   FROM publisher_accounts a
   LEFT JOIN data_documents d ON d.collection_path='accounts' AND d.id=a.id
   LEFT JOIN document_shadow s ON s.collection_path='accounts' AND s.id=a.id
   WHERE a.id=json_extract(m.value,'$.id'))
 WHEN 'drafts' THEN (SELECT source_revision||':'||state FROM publisher_drafts
   WHERE id=json_extract(m.value,'$.id') AND state NOT IN ('published','cancelled'))
 ELSE COALESCE(
   (SELECT revision FROM data_documents WHERE collection_path=json_extract(m.value,'$.path') AND id=json_extract(m.value,'$.id')),
   (SELECT s.source_update_time FROM document_shadow s WHERE s.collection_path=json_extract(m.value,'$.path') AND s.id=json_extract(m.value,'$.id')
    AND NOT EXISTS(SELECT 1 FROM data_deleted_documents t WHERE t.collection_path=s.collection_path AND t.id=s.id)))
 END) IS NOT json_extract(m.value,'$.expectedRevision'))
BEGIN SELECT RAISE(ABORT,'data_transaction_conflict'); END;

-- Preserve the entire projection trigger; only replace the correlated tombstone scan.
DROP TRIGGER IF EXISTS data_live_draft_mutation;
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
 DELETE FROM data_deleted_documents WHERE (collection_path,id) IN (SELECT json_extract(value,'$.path'),json_extract(value,'$.id') FROM json_each(NEW.mutations_json) WHERE json_extract(value,'$.op')='set');
END;
