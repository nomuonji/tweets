-- Sparse indexes for actual owned-content and experiment attribution.
-- Non-attributed posts do not acquire an index entry. Keep D1 authority,
-- frozen baseline, overlay/tombstone precedence and existing quotas intact.
CREATE INDEX IF NOT EXISTS idx_shadow_owned_post ON document_shadow(collection_path,json_extract(payload_json,'$.account_id'),json_extract(payload_json,'$.owned_content_item_id'),id)
 WHERE json_type(payload_json,'$.account_id')='text' AND json_type(payload_json,'$.owned_content_item_id')='text';
CREATE INDEX IF NOT EXISTS idx_overlay_owned_post ON data_documents(collection_path,json_extract(payload_json,'$.account_id'),json_extract(payload_json,'$.owned_content_item_id'),id)
 WHERE json_type(payload_json,'$.account_id')='text' AND json_type(payload_json,'$.owned_content_item_id')='text';
CREATE INDEX IF NOT EXISTS idx_shadow_experiment_batch ON document_shadow(collection_path,json_extract(payload_json,'$.draft_provenance.batchId'),id)
 WHERE json_type(payload_json,'$.draft_provenance.batchId')='text';
CREATE INDEX IF NOT EXISTS idx_overlay_experiment_batch ON data_documents(collection_path,json_extract(payload_json,'$.draft_provenance.batchId'),id)
 WHERE json_type(payload_json,'$.draft_provenance.batchId')='text';
