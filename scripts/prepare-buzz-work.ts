/**
 * Materialize compact, restartable, source-verified work for the ChatGPT
 * scheduled writer. NO drafts, posts, publishing, approval, or generated copy.
 *
 * Read costs: inventory first, then only recent receipts and relevant sources
 * when a publishing-enabled account actually needs stock.
 * Existing authored work is preserved instead of reset by a cron retry.
 */
import { createHash } from "node:crypto";
import { DateTime } from "luxon";
import { adminDb } from "@/lib/firebase/admin";
import { getAccounts, getOpenDraftInventory } from "@/lib/services/firestore.server";
import { isDiscoveryEnabled, isPublishingEnabled } from "@/lib/account-gates";
import { getCharacterVersion, belongsToCharacterVersion } from "@/lib/character-version";
import { selectResearchEvidence, verifyEvidenceSources } from "@/lib/buzz-replenishment-evidence";
import type { ExternalPostDoc, ExternalPostObservationDoc } from "@/lib/types";

const COLLECTION = "buzz_replenishment_work";
const CHUNK = 80;

async function collectEvidence(targetAccountIds: ReadonlySet<string>, nowMs: number) {
  // The verifier accepts 30 days. Use a one-day boundary cushion for legacy
  // UTC ISO representations, then retain the verifier's exact time check.
  const cutoff = new Date(nowMs - 31 * 86_400_000).toISOString();
  const receiptSnapshots = await adminDb.collection("external_post_observations")
    .where("fetched_at", ">=", cutoff).get();
  const receipts = receiptSnapshots.docs.map(x => x.data() as ExternalPostObservationDoc)
    .filter(receipt => receipt.discovery_origin === "blind_discovery" ||
      (receipt.discovery_origin === "account_keyword" && targetAccountIds.has(receipt.target_account_id ?? "")));
  const refs = Array.from(new Set(receipts.map(x => x.external_post_id).filter(Boolean)))
    .map(id => adminDb.collection("external_posts").doc(id));
  const posts = new Map<string, ExternalPostDoc>();
  for (let i = 0; i < refs.length; i += CHUNK) {
    const snapshots = await adminDb.getAll(...refs.slice(i, i + CHUNK));
    for (const s of snapshots) {
      if (s.exists) posts.set(s.id, { id: s.id, ...s.data() } as ExternalPostDoc);
    }
  }
  return { ...verifyEvidenceSources(receipts, posts, nowMs), receiptsRead: receiptSnapshots.size, sourcesRead: refs.length };
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function main() {
  const startedAt = DateTime.utc().toISO()!;
  const [accounts, inventory] = await Promise.all([getAccounts(), getOpenDraftInventory()]);
  const eligible = accounts
    .filter(x => x.platform === "threads" && isPublishingEnabled(x))
    .map(account => {
      const version = getCharacterVersion(account);
      const available = (inventory.get(account.id) ?? [])
        .filter(draft => belongsToCharacterVersion(draft, version)).length;
      return { account, version, needed: Math.max(0, 5 - available) };
    })
    .filter(x => x.needed > 0);
  if (eligible.length === 0) {
    console.log("[Buzz Prep] " + JSON.stringify({ eligibleAccounts: 0, prepared: 0, preserved: 0, skipped: 0, blocked: 0, observationsRead: 0, verifiedSources: 0, accounts: [] }));
    return;
  }
  const source = await collectEvidence(new Set(eligible.map(x => x.account.id)), Date.parse(startedAt));

  const current = await Promise.all(eligible.map(async item => {
    // A bare .limit() without ordering picks *arbitrary* Firestore documents;
    // that previously ranked July posts ahead of the account's November posts.
    // Prefer the indexed newest-first query, falling back to a COMPLETE account
    // scan (never a bounded, unordered sample) only when index is missing.
    const query = adminDb.collection("posts").where("account_id", "==", item.account.id);
    let snapshots;
    try {
      snapshots = await query.orderBy("created_at", "desc").limit(12).get();
    } catch (error) {
      if (!String((error as Error).message ?? error).includes("requires an index")) throw error;
      snapshots = await query.get();
    }
    const recentPosts = snapshots.docs
      .map(doc => ({
        text: String(doc.get("text") ?? "").slice(0, 500),
        createdAt: String(doc.get("created_at") ?? ""),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 12);
    return { ...item, recentPosts };
  }));
  current.sort((a, b) =>
    String(a.recentPosts[0]?.createdAt ?? "").localeCompare(String(b.recentPosts[0]?.createdAt ?? "")) ||
    a.account.id.localeCompare(b.account.id));

  const result = { eligibleAccounts: current.length, prepared: 0, preserved: 0, skipped: 0, blocked: 0, observationsRead: source.receiptsRead, verifiedSources: source.verified.length, accounts: [] as Array<{accountId: string; targetKeywordSources: number; sources: number; reason: string | null}> };
  for (const [index, item] of Array.from(current.entries())) {
    const { account, version, needed, recentPosts } = item;
    // Respect explicit discoveryEnabled=false. The independent blind corpus
    // can teach creative mechanics, but cannot prove dictionary/legal facts.
    const accountDiscoveryEnabled = isDiscoveryEnabled(account);
    const sample = selectResearchEvidence(source.verified, 15, account.id, {
      requireAccountKeywordEvidence: accountDiscoveryEnabled,
    });
    const research = {
      clusters: sample.clusters,
      // Exact immutable receipts + corresponding public original post; the
      // scheduled writer can cite sourcePostIds but must not invent sources.
      sources: sample.sources.map(x => ({
        // An independent observation teaches a transferable mechanism only;
        // only target-account keyword evidence may ground the post's subject.
        evidenceRole: x.receipt.discovery_origin === "account_keyword" ? "topic_source" : "mechanism_only",
        post: {
          id: x.post.id, platform: x.post.platform, platform_post_id: x.post.platform_post_id,
          text: x.post.text, url: x.post.url, author_handle: x.post.author_handle,
          author_followers: x.post.author_followers ?? null,
          created_at: x.post.created_at, fetched_at: x.post.fetched_at,
          engagement_rate: x.post.engagement_rate, metrics: x.post.metrics,
          search_keyword: x.post.search_keyword ?? null,
          discovery_query_id: x.post.discovery_query_id ?? null,
          discovery_origin: x.post.discovery_origin ?? null,
          discovery_mode: x.post.discovery_mode ?? null,
        },
        receipt: x.receipt,
      })),
      metrics: sample.metrics,
      guard: {
        passed: !sample.reason,
        reason: sample.reason ?? null,
        observationsRead: source.receiptsRead,
        distinctSourcePostsRead: source.sourcesRead,
        verifiedSources: source.verified.length,
        targetKeywordSources: sample.metrics.targetKeywordObservations,
        topicEvidenceMode: accountDiscoveryEnabled ? "account_keyword" : "independent_primary_sources_required",
        topicSourcesVerified: accountDiscoveryEnabled && sample.metrics.targetKeywordObservations > 0,
        independentPrimarySourcesRequired: !accountDiscoveryEnabled,
        topicSourceIds: sample.sources.filter(x => x.receipt.discovery_origin === "account_keyword").map(x => x.post.id),
        mechanismOnlySourceIds: sample.sources.filter(x => x.receipt.discovery_origin === "blind_discovery").map(x => x.post.id),
        targetAccountId: account.id,
        rejected: source.rejected,
        verifiedAt: startedAt,
      },
    };
    const sourceDigest = digest(sample.sources.map(x => [x.post.id, x.receipt.id, x.receipt.text_hash]).sort());

    result.accounts.push({ accountId: account.id, targetKeywordSources: research.guard.targetKeywordSources, sources: sample.sources.length, reason: sample.reason ?? null });
    const ref = adminDb.collection(COLLECTION).doc(account.id);
    const safeAccount = {
      accountId: account.id, handle: account.handle, platform: "threads" as const,
      characterVersion: version, neededDraftCount: needed,
      concept: account.concept ?? "", capturedAt: startedAt,
      minPostLength: account.minPostLength ?? null,
      maxPostLength: account.maxPostLength ?? null,
      lastPostExecutedAt: account.lastPostExecutedAt ?? null,
    };
    const fingerprint = digest([3, sourceDigest, safeAccount.accountId, version, needed, safeAccount.concept]);
    const status = sample.reason ? "blocked_evidence" : "research_ready";
    const action = await adminDb.runTransaction(async tx => {
      const snapshot = await tx.get(ref);
      const existing = snapshot.data() ?? {};
      // Preserve user-authored intermediate research across routine wake-ups;
      // refresh an abandoned draft after 7 days so a stale corpus cannot
      // remain in the queue indefinitely. Staged packets are handled by Relay.
      const authored = ["research_in_progress", "concepts_ready", "copy_ready"].includes(String(existing.status));
      const ageMs = Date.now() - Date.parse(String(existing.preparedAt ?? ""));
      if (existing.characterVersion === version &&
          ((authored && (existing.progress?.blockedFingerprint !== existing.fingerprint || existing.fingerprint === fingerprint) && Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 7 * 86_400_000) ||
           ["staged", "processing"].includes(String(existing.status)))) {
        return "preserved" as const;
      }
      if (existing.fingerprint === fingerprint && existing.status === status &&
          existing.preflightVersion === 3 && existing.priority === index &&
          existing.recentPosts?.[0]?.createdAt === recentPosts[0]?.createdAt) {
        return "skipped" as const;
      }
      tx.set(ref, {
        accountId: account.id,
        characterVersion: version,
        fingerprint,
        preflightVersion: 3,
        status,
        priority: index,
        account: safeAccount,
        research,
        recentPosts,
        progress: {
          stage: status,
          nextStep: sample.reason
            ? "Collect verified original posts about this account's topic if discovery is enabled; otherwise verify independent primary sources. Blind-only observations are not topic facts; do not draft."
            : accountDiscoveryEnabled
              ? "Use only account-keyword topicSourceIds to ground topic claims. Blind mechanismOnlySourceIds teach creative mechanisms only. Check each proposed angle against the actual primary text; reject mismatches. Explicit hypotheses must not make invented factual claims."
              : "External discovery is explicitly disabled for this account. Preserve that setting. Use blind mechanismOnlySourceIds for transferable creative mechanics ONLY; verify each proposed learning/legal/technical fact against real independently fetched original primary sources (e.g. authoritative dictionaries or official materials), recording URL, check time, verified fact and limitation in candidateBriefs.primarySources. No primary sources = no factual brief and no draft.",
          candidateCount: 0,
          draftCount: 0,
        },
        preparedAt: startedAt,
        updatedAt: startedAt,
        ...(!snapshot.exists ? { createdAt: startedAt } : {}),
      });
      return status === "blocked_evidence" ? "blocked" as const : "prepared" as const;
    });
    result[action] += 1;
  }
  console.log("[Buzz Prep] " + JSON.stringify(result));
  // Missing evidence is a tracked state, not an excuse to bypass the Harness.
  if (current.length > 0 && result.accounts.every(x => x.reason !== null)) process.exitCode = 1;
}
main().catch(error => {
  console.error("[Buzz Prep] Failed:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
