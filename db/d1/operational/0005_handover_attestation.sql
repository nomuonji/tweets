CREATE TABLE IF NOT EXISTS publisher_handover_attestations (
 id TEXT PRIMARY KEY, guard_version TEXT NOT NULL, verified_at TEXT NOT NULL,
 deployment_sha TEXT NOT NULL, evidence TEXT NOT NULL
);
