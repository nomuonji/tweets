CREATE TRIGGER IF NOT EXISTS publisher_checkpoint_live_guard BEFORE UPDATE OF phase ON publisher_attempts
WHEN NEW.phase='publishing' AND NOT EXISTS(
 SELECT 1 FROM publisher_control c JOIN publisher_accounts a ON a.id=OLD.account_id JOIN publisher_drafts d ON d.id=OLD.draft_id
 WHERE c.id=1 AND c.mode='active' AND c.source_fence_verified=1 AND c.epoch=OLD.epoch AND a.enabled=1 AND a.dirty=0
 AND a.character_version=d.character_version AND OLD.lease_until_ms>CAST(unixepoch('subsec')*1000 AS INTEGER)
)
BEGIN SELECT RAISE(ABORT,'publisher_checkpoint_stale'); END;
