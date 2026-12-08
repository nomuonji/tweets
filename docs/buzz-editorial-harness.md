# Buzz Editorial Harness

## Purpose

Prevent the SNS drafting process from silently skipping research, idea divergence, reader-side selection and final review. A prompt/checklist is not sufficient: the server must reject a save request without a complete evidence packet and exact-copy authorization receipt.

## Runtime sequence

get_system_health → get_generation_work → get_generation_brief → external corpus discovery → mechanism cards → 15+ concept candidates → per-copy gates → submit_buzz_harness_run → approve_buzz_harness_run → create_drafts → inventory readback.

### Stage 1 — evidence and editorial validation

The caller submits a BuzzHarnessPacketSchema packet. The server independently reads:
- Live account profile and character version.
- Current usable draft inventory.
- Referenced records in the canonical external_posts collection.
- Recent published posts and existing drafts for duplicate checks.

Hard requirements:
- 3+ distinct search clusters/keywords.
- 6+ actual posts from 4+ distinct authors.
- Both Top and Latest acquisition lanes.
- 30%+ observations from blind discovery, with at least 30% of clusters backed by canonical collector-written `discovery_origin=blind_discovery` and a matching `discovery_query_id`. A packet's `origin` field alone is never evidence.
- Actual source IDs, text, author, canonical URL, search keyword, collector query identity, publication/fetch time, acquisition lane and measured follower-relative engagement signal.
- Account-keyword and reference-account results are not blind discovery. The current account-scoped collector records those as such; until a separate blind-discovery acquisition path writes canonical blind receipts, the harness must reject the packet rather than count a caller-labelled cluster.
- At least two counterexamples, including a post in the sample's lowest engagement quartile.
- 3+ distinct response mechanisms.
- 15+ distinct candidate concepts from 3+ mechanisms.
- Live persona/inventory snapshots match.
- Every final text has Baka Model, Idea Resonance and Social Post Quality Gate A–G PASS notes.
- Statistic/research-first hooks are rejected.
- Every final text must match the server-validated exact-copy manifest. Length limits are checked before authorization and again on save.
- Existing content and within-batch similarity checks pass.

A successful submission creates a buzz_harness_runs/{runId} audit record with status awaiting_review. This is deliberately not saveable.

### Stage 2 — model-neutral exact-copy authorization

Both research v1 and production v2 use the writer's mandatory per-copy Baka/Resonance/A–G evaluations and server evidence validation. The model name is descriptive metadata, not a provider or model eligibility condition. There is no mandatory external reviewer or second model call.

Call approve_buzz_harness_run with runId/reportHash. The server atomically checks pending status, schema, expiry, report/packet hash, validation errors, exact per-account copy hashes and the unconsumed manifest. The receipt explicitly records independentReview=false and reviewerProvider=none. Existing rejected, failed, consumed or expired runs are not reopened. Submit a fresh packet with the current account/source state. Legacy retry arguments are accepted for compatibility, not to initiate review.

This authorizes saving only; it does not prove editorial quality, independent judgment, or market success. The writer must actually evaluate the final copy, reject weak candidates and record distinct reasons.

### Stage 3 — exact-copy save

The create_drafts MCP tool requires:
- harnessRunId
- harnessApprovalHash
- Current expectedCharacterVersion
- Exact copy matching the SHA-256 hash in the approved manifest
- Matching provenance.buzzRunId, candidateId and sorted externalPostIds

The service re-reads account, inventory and the harness document inside the same Firestore transaction. It checks persona/version, approval hash, expiry, one-use-per-account consumption and exact final-copy/source mapping before creating any draft. It records consumption in the same transaction.

After review, text cannot be edited by update_draft or the dashboard API. Revisions require a new harness run. Publication remains owned by the existing scheduler.

## Bypass closure

- .github/workflows/auto-generate-drafts.yml: no longer scheduled; legacy workflow refuses generation.
- scripts/auto-generate-drafts.ts: fail-closed deprecation entry point.
- prompt-service.generatePosts/generatePost: throw instead of direct Firestore write.
- saveDraft: deprecated and throws.
- .agent/workflows/scripts/save_drafts.ts: direct Firestore writer removed; fails closed.
- POST /api/drafts: requires harness approval hash and provenance.
- MCP create_drafts: requires second-stage approval hash.
- MCP and dashboard update paths cannot change harness-approved copy/hashtags.

## Audit and test

The audit record stores:
- Packet/report hashes.
- Source-post fingerprints and evidence metrics.
- Account and character-version receipts.
- Gate results, candidate count and corpus coverage.
- Exact approved text hashes and source attribution.
- Writer quality gate validation and exact-copy authorization receipt (no independent review claim); historical independent receipts remain intact.
- Approval hash, expiry and consumed account IDs.

npm run test:buzz-harness checks acceptance and rejection cases for evidence coverage, author diversity, reaction bands, source verification, authorization state/hash/expiry, exact-copy manifest and length, statistic-first hooks and minimum divergence. The same test is included in prebuild and the dedicated GitHub Actions workflow.

## Known limitations

- The harness validates only posts already stored in the canonical `external_posts` collection. It does not itself crawl X or authenticate that the caller read the whole source page; acquisition/sync is a separate stage. Independent Blind Discovery is implemented as a separate account-independent X search collector; it writes append-only acquisition receipts to `external_post_observations`. The Harness validates the exact receipt rather than mutable fields on `external_posts`. The collector is scheduled through GitHub Actions after merge; do not treat it as operationally verified until a successful run and receipt readback are confirmed.
- Writer model metadata is not authenticated as a credential. The server checks structural evidence and gates, not subjective editorial truth.
- The minimum corpus and follower-relative engagement signal requirements can reject a run if the source pool is incomplete. The correct response is to collect evidence, not lower thresholds.
- PASS is an editorial/evidence gate, not a human panel, market experiment or prediction of virality.
