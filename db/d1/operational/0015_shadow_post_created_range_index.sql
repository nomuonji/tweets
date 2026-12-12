-- Existing fixed-age snapshot candidate query constrains collection_path
-- and a text created_at range, without an account_id equality predicate.
-- The account/date index cannot serve that range. Index only dated shadow
-- documents; overlay already has idx_data_created. No publisher state change.
-- Apply only in an approved migration window after assessing D1 index-build
-- writes/storage and reconciling the existing pending schema migration.
CREATE INDEX IF NOT EXISTS idx_shadow_post_created_text
ON document_shadow(collection_path,json_extract(payload_json,'$.created_at'),id)
WHERE json_type(payload_json,'$.created_at')='text';
