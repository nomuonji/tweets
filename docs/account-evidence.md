# Account evidence / Muse integration

## Contract
The account evidence pool is append-only research data in the existing operational D1 database (separate table). It uses the existing production Vercel workload identity and MCP authentication. It does not use Firestore, depend on publisher activation, edit account settings, change drafts, schedule, or approve any strategy. Dashboard: /account-evidence, linked from /strategy-preparation.

- save_account_observation: send observation {platform, handle, observed_at (ISO timestamp of observation), source, source_ref, limitations, window_label, period_start, period_end, metrics:[{name,value,unit,scope}], facts:[]}. Use null for both unknown dates and omit missing metrics. Distinguish views, impressions, reach, net follower change and conversion. Use the actual observed period, not a guessed one. Source ref should identify the report or source without secrets or private audience identifiers.
- list_account_observations: filter by platform and handle, use cursor for subsequent pages.
- save_account_analysis: send analysis {platform,handle,observed_at,source,source_ref,limitations,observation_ids,findings,hypotheses,recommendations,counterevidence,next_test}. Observation IDs must exist and at least one must be for the target. Cross-account comparisons can cite other IDs. Findings, hypotheses and recommendations are not measurements. Exact retries are deduplicated by content. Corrections are additional records with explicit references in facts/limitations.
- list_account_analyses: same filter/pagination.
- get_strategy_evidence: accountId, limit. Returns current account handle, platform, character version and associated observations and analyses. Call before revising strategy preparation, cite observation IDs as reported evidence and include source/period/limitations. Do not treat external reports as verified causal effects, verified sales, or approval. Preserve existing strategy/tactical review gates.

An unregistered Instagram/Threads account is stored by platform + normalized handle. An account ID is linked only when the live publisher account matches uniquely. Never guess a match across platforms or old handles. Handle is an observed identity, not permanent proof of account ownership.

## Operating instructions for Muse
Use account insights available to you; save only metrics actually shown to you (source, period, units, scope and limitations). Save account observations first, then analyses using returned observation IDs. Don't store OAuth tokens, capability URLs, passwords, private audience identifiers, or raw user messages. Do not publish or modify account settings in this research workflow. Repeated saves should use the same observation timestamp and record contents. A new measurement window is a new record. Do not claim external reports have been independently verified. Existing strategy pool stays the decision authority.

## Deployment
Apply db/d1/account-evidence/0001_account_evidence.sql to tweets-operational first. Deploy the existing OIDC worker with account-evidence.mjs included; verify publisher routes remain intact. Then deploy the app and refresh MCP tools. No generic data-store migration cutover or new scheduler is required.
