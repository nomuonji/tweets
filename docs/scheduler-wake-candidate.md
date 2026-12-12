# Independent scheduler wake — deployment candidate only

Not installed. The current GitHub schedule and recovery wake-ups remain authoritative.
The candidate Worker requests the existing scheduler.yml workflow on main every 15 minutes
at the same UTC minutes (7,22,37,52). It has no D1 or Threads credentials and exposes
no HTTP trigger. The existing D1 claim/epoch/concurrency protections remain unchanged.
The existing scheduler OIDC policy already permits workflow_dispatch on main.

Before any activation, obtain approval for the replacement schedule, a dedicated secret
restricted to nomuonji/tweets Actions write, and verified plan/usage limits. Never store
the secret in source, logs, issue comments, or chat. Do not bind the operational D1 database.
No deployment configuration or automated deployment is included.

After authorization, validate credential scope and cost, choose a cutover boundary,
replace rather than add to the existing 15-minute cron, and retain existing maintenance
recovery triggers. Avoid a manual publishing dispatch solely to test authentication.
Observe the first ordinary scheduled runs in GitHub Actions and D1 receipts, separately
from draft availability. 204 means acceptance, not execution or publication.
A rejected or uncertain HTTP response is a failed wake; do not retry immediately.
Delayed triggers at or beyond the next interval are rejected. GitHub Actions queue delays
and possible platform delivery duplication remain possible; the existing publisher
authority and concurrency controls remain necessary. No exactly-once wake claim.

Rollback: remove the candidate trigger and restore the original GitHub cron
at the same cadence; retain D1 authority. Do not replay old publication attempts.
Expected nominal requests: 96/day (2880/30 days); actual Workers CPU and account
entitlements are unverified. The tests use mocked HTTP only and send no dispatches.
