import { hasUsablePerformanceSnapshot } from "./performance-snapshots";
import type { PostDoc } from "./types";

// Advisory only. Reuse the Relay's existing duplicate-check sample. No new
// reads, stored raw responses, draft text changes or dependencies on analysis.
export function buildWriterFeedback(
  posts: readonly Partial<PostDoc>[], accountId: string, version: number, asOf: string,
) {
  const now = Date.parse(asOf);
  if (!Number.isFinite(now)) return undefined;
  const seen = new Set<string>();
  const sample = posts.flatMap<{views:number|null;reactions:number|null;hook:string}>(post => {
    const id = post.platform_post_id;
    const created = post.created_at;
    if (!id || typeof created !== "string" || typeof post.text !== "string" ||
        post.platform !== "threads" || post.account_id !== accountId ||
        post.character_version !== version || !post.source_draft_id ||
        post.media_type !== "text" || post.has_url !== false ||
        post.affiliate_product_id || post.affiliate_offer_id || post.owned_content_item_id ||
        post.promo_replied_at || post.affiliate_reply_id || seen.has(id)) return [];
    const age = now - Date.parse(created);
    if (!(age >= 78 * 3600000 && age <= 30 * 86400000)) return [];
    seen.add(id);
    const snap = post.performance_snapshots?.["72h"];
    if (!hasUsablePerformanceSnapshot(created, snap, "72h") ||
        snap.exposure_metric !== "views" || Date.parse(snap.captured_at) > now ||
        !Number.isSafeInteger(snap.metrics.impressions)) return [{ views: null, reactions: null, hook: "" }];
    const m = snap.metrics;
    // Older metrics may have zero placeholders. Only use explicitly complete
    // counters. Replies can include the author. This is not buyer intent.
    const counts = [m.likes, m.replies, m.reposts_or_rethreads, m.quotes];
    const reactions = Array.isArray(m.reaction_counters_missing) &&
        m.reaction_counters_missing.length === 0 &&
        counts.every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
      ? m.likes + m.replies + m.reposts_or_rethreads + m.quotes! : null;
    const hook = Array.from(post.text.replace(/\s+/g, " ").trim()).slice(0, 48).join("");
    return [{ views: m.impressions, reactions, hook }];
  });
  const measured = sample.filter(x => x.views !== null);
  if (measured.length < 5) return undefined;
  const sorted = measured.map(x => x.views!).sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  const medianViews = (sorted[mid] + sorted[Math.floor((sorted.length-1)/2)]) / 2;
  const known = measured.filter(x => x.views! > 0 && x.reactions !== null);
  const zero = known.filter(x => x.reactions === 0);
  const mostSeen = (items: typeof known) =>
    items.filter(x => x.hook).sort((a,b) => b.views! - a.views!)[0] ?? null;
  return {
    asOf, accountId, characterVersion: version, window: "72h" as const,
    eligible: sample.length, measured: measured.length, medianViews,
    zeroViews: sorted.filter(v => v === 0).length,
    knownReactionsWithViews: known.length, noReaction: zero.length,
    ...(known.length >= 5 ? {
      withReaction: mostSeen(known.filter(x => x.reactions! > 0)),
      withoutReaction: mostSeen(zero),
    } : {}),
  };
}
