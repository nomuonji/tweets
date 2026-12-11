-- D1 Insights: account_id + created_at ordered query scanned ~490k rows
-- in 63 sampled executions on 2026-12-11. Only index documents with the
-- exact scalar types used by this query; no credential/publisher table change.
CREATE INDEX IF NOT EXISTS idx_shadow_account_created_text
ON document_shadow(collection_path,json_extract(payload_json,'$.account_id'),json_extract(payload_json,'$.created_at'),id)
WHERE json_type(payload_json,'$.account_id')='text' AND json_type(payload_json,'$.created_at')='text';
CREATE INDEX IF NOT EXISTS idx_overlay_account_created_text
ON data_documents(collection_path,json_extract(payload_json,'$.account_id'),json_extract(payload_json,'$.created_at'),id)
WHERE json_type(payload_json,'$.account_id')='text' AND json_type(payload_json,'$.created_at')='text';
