# Shared reference corpus
My Portal owns the general X timeline research corpus. Tweets stores only optional X IDs per account (`myPortalReferencePostIds`, max 20, decimal strings) and uses its existing `discoveryKeywords` and character sheet to select useful examples.

- `get_generation_work` and `get_generation_brief` expose `referenceResearch` for agents with the My Portal connector. The caller reads `x_research_posts_list` using literal text/handle queries; an ID pin must be matched to a returned record, not assumed to be searchable. Unavailable references are reported. The runtime does not call My Portal itself and requires no new token or My Portal change.
- Pin/unpin via the existing optimistic `update_account` call, passing the complete array of IDs in changes. [] clears pins. Only select posts actually observed in the corpus. No automatic bulk copy or migration.
- `external_posts` and `external_post_observations` remain the canonical local evidence required for editorial validation. Do not pass a shared corpus post ID as an evidence receipt, fabricate discovery lanes or change editorial/publishing gates.
- Preserve legacy account-specific exemplary posts and tips. The shared corpus is supplementary; an unavailable connector does not disable existing operation. Do not import shared post bodies or metrics into local generic reference storage.
- The live Tweets operator context `shared_reference_posts_v1` records the same contract.
