import { DateTime } from "luxon";
import { isDiscoveryD1AdmissionBlocked as isD1AdmissionBlocked } from "@/lib/discovery-budget-boundary";
import { runBudgetBoundedAccounts } from "@/lib/sync-budget-boundary";
import { adminDb } from "@/lib/firebase/admin";
import { calculateScore } from "@/lib/scoring";
import { extractPattern } from "@/lib/pattern";
import { buildPerformanceSnapshotUpdate } from "@/lib/performance-snapshots";
import { AccountDoc, PostDoc, Platform, PostMetrics } from "@/lib/types";
import { isPublishingEnabled } from "@/lib/account-gates";
import { fetchRecentXPosts } from "@/lib/platforms/x";
import { fetchRecentThreadsPosts } from "@/lib/platforms/threads";
import { SyncPostPayload } from "@/lib/platforms/types";
import { getAccounts, upsertPost } from "./firestore.server";
import { reconcileAffiliateLinkForPost } from "./affiliate-tracking-service";
import { maybeAffiliateOfferReply, reconcilePendingAffiliateReplies } from "./affiliate-offer-service";
import {
  getLastSuccessfulPromoReplyTime,
  isPromoReplyEligible,
  maybePromoReply,
} from "./promo-reply-service";
import {
  DEFAULT_STEADY_STATE_FETCH_LIMIT,
  selectPostsForPersistence,
} from "./sync-policy";

type SyncOptions = {
  lookbackDays?: number;
  maxPosts?: number;
  projectId?: string;
  accountIds?: string[];
  /** Only sync accounts that are still publishing. Saves paid API calls on
   * accounts whose own timeline cannot have new posts. */
  onlyPublishing?: boolean;
};

type FetchPostsResult = {
  posts: SyncPostPayload[];
  debug: string[];
};

export type SyncResult = {
  accountId: string;
  handle: string;
  displayName?: string;
  platform: Platform;
  fetched: number;
  stored: number;
  promoReplies?: number;
  promoAttempts?: number;
  promoFailures?: number;
  promoHaltedReason?: string;
  affiliateLinksReconciled?: number;
  affiliateOfferReplies?: number;
  affiliateOfferAttempts?: number;
  affiliateOfferFailures?: number;
  affiliateOfferHaltedReason?: string;
  error?: string;
  d1AdmissionBlocked?: boolean;
  deferred?: boolean;
  debug: string[];
};

const MAX_PROMO_REPLIES_PER_SYNC = 2;

function parsePositiveNumber(value?: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function getDefaults(): { lookbackDays?: number; maxPostsCap?: number } {
  const lookbackDays = parsePositiveNumber(
    process.env.SYNC_INITIAL_LOOKBACK_DAYS?.trim() ?? null,
  );
  const maxPostsCap = parsePositiveNumber(
    process.env.SYNC_MAX_POSTS?.trim() ?? null,
  );

  return {
    lookbackDays,
    maxPostsCap,
  };
}

function normalizeMetrics(metrics: PostMetrics): PostMetrics {
  return {
    impressions: metrics.impressions ?? null,
        ...(metrics.reaction_counters_missing !== undefined ? {reaction_counters_missing: metrics.reaction_counters_missing} : {}),
    likes: metrics.likes ?? 0,
    replies: metrics.replies ?? 0,
    reposts_or_rethreads: metrics.reposts_or_rethreads ?? 0,
    quotes: metrics.quotes ?? 0,
    link_clicks: metrics.link_clicks ?? null,
  };
}

async function fetchPostsForAccount(
  account: AccountDoc,
  options: SyncOptions,
): Promise<FetchPostsResult> {
  const defaults = getDefaults();
  const lookbackInput = options.lookbackDays ?? defaults.lookbackDays;
  const lookbackDays =
    typeof lookbackInput === "number" && lookbackInput > 0
      ? lookbackInput
      : undefined;

  // Keep enough recent Threads posts in the same API response to reach the
  // 72h checkpoint even for high-cadence accounts (up to 10 posts/day).
  // X retains its previous fetch depth and refresh window.
  const platformDefault =
    account.platform === "threads"
      ? account.sync_cursor ? 50 : 100
      : account.promoReplyEnabled === true
        ? Math.max(DEFAULT_STEADY_STATE_FETCH_LIMIT, 50)
        : DEFAULT_STEADY_STATE_FETCH_LIMIT;
  const requestedMax = options.maxPosts;
  let maxPosts =
    typeof requestedMax === "number" && requestedMax > 0
      ? requestedMax
      : platformDefault;

  if (defaults.maxPostsCap) {
    maxPosts = Math.min(maxPosts, defaults.maxPostsCap);
  }
  maxPosts = Math.max(1, Math.floor(maxPosts));

  let startTime: string | undefined;
  if (lookbackDays) {
    startTime = DateTime.utc().minus({ days: lookbackDays }).toUTC().toISO();
  }

  const debugLines = [
    lookbackDays ? `Mode: lookback (${lookbackDays}d)` : "Mode: latest posts (default)",
    `Fetch limit: ${maxPosts}`,
  ];

  if (account.platform === "x") {
    const result = await fetchRecentXPosts(account, {
      startTime,
      limit: maxPosts,
    });
    return {
      posts: result.posts,
      debug: [...debugLines, ...result.debug],
    };
  }

  const result = await fetchRecentThreadsPosts(account, {
    since: startTime,
    limit: maxPosts,
  });

  return {
    posts: result.posts,
    debug: [...debugLines, ...result.debug],
  };
}

function toPostDocument(account: AccountDoc, payload: SyncPostPayload): PostDoc {
  const normalizedMetrics = normalizeMetrics(payload.metrics);
  const score = calculateScore({ metrics: normalizedMetrics });
  const createdAtIso = DateTime.fromISO(payload.created_at).toUTC().toISO();
  const fetchedAt = DateTime.utc();
  const performanceSnapshots = buildPerformanceSnapshotUpdate(
    createdAtIso ?? payload.created_at,
    normalizedMetrics,
    account.platform === "threads" ? "views" : "impressions",
    fetchedAt.toJSDate(),
  );

  return {
    id: `${account.platform}_${payload.platform_post_id}`,
    account_id: account.id,
    platform: account.platform,
    platform_post_id: payload.platform_post_id,
    text: payload.text,
    created_at: createdAtIso,
    media_type: payload.media_type,
    has_url: payload.has_url,
    metrics: normalizedMetrics,
    score,
    pattern: extractPattern(payload.text),
    raw: payload.raw,
    raw_gcs_url: payload.raw_gcs_url ?? null,
    url: payload.url ?? null,
    fetched_at: fetchedAt.toISO()!,
    ...(Object.keys(performanceSnapshots).length > 0
      ? { performance_snapshots: performanceSnapshots }
      : {}),
  } as PostDoc;
}

async function updateAccountCursor(account: AccountDoc, cursor: string) {
  await adminDb.collection("accounts").doc(account.id).set(
    {
      sync_cursor: cursor,
      updated_at: DateTime.utc().toISO(),
    },
    { merge: true },
  );
}

export async function syncPostsForAllAccounts(
  options: SyncOptions = {},
): Promise<SyncResult[]> {
  const accounts = await getAccounts();
  const filterSet =
    options.accountIds && options.accountIds.length > 0
      ? new Set(options.accountIds)
      : null;

  const targetAccounts = filterSet
    ? accounts.filter((account) => filterSet.has(account.id))
    : options.onlyPublishing
      ? accounts.filter((account) => isPublishingEnabled(account))
      : accounts;

  if (targetAccounts.length === 0) {
    return [];
  }

  // Recover ambiguous affiliate replies once per sync across all accounts.
  // This is read-only on Threads and only links an exact existing reply in DB.
  // It never repeats an uncertain external publish.
  try {
    const recovery = await reconcilePendingAffiliateReplies(targetAccounts);
    if (recovery.recovered || recovery.unresolved || recovery.errors) {
      console.info("[Sync] Affiliate reply recovery", recovery);
    }
  } catch (error) {
    if (isD1AdmissionBlocked(error)) throw error;
    console.warn("[Sync] Affiliate reply recovery deferred",
      error instanceof Error ? error.message : String(error));
  }

  return runBudgetBoundedAccounts<AccountDoc, SyncResult>(targetAccounts, async account => {
    let fetched=0, stored=0;
    try {
      const { posts: payloads, debug } = await fetchPostsForAccount(
        account,
        options,
      );
      fetched=payloads.length;
      const payloadsToPersist = selectPostsForPersistence(
        account,
        payloads,
        DateTime.utc(),
        // Threads needs a 78h refresh horizon to catch its 72h checkpoint.
        // X keeps the existing 48h default to avoid increasing its API usage.
        account.platform === "threads" ? 84 : undefined,
      );
      const posts = payloadsToPersist.map((item) =>
        toPostDocument(account, item),
      );

      let affiliateLinksReconciled = 0;
      for (const post of posts) {
        await upsertPost(post);
        stored++;
        try {
          const reconciliation = await reconcileAffiliateLinkForPost(post.id);
          if (reconciliation.status === "linked") affiliateLinksReconciled += 1;
        } catch (error) {
          if (isD1AdmissionBlocked(error)) throw error;
          console.error("[Sync] Affiliate link reconciliation failed for post", post.id, error);
        }
      }

      // Process the strongest posts first, while still storing every fetched post.
      // The second reply in the same sync bypasses the normal inter-sync cooldown;
      // the per-sync cap prevents a burst larger than two replies per account.
      let promoReplies = 0;
      let promoAttempts = 0;
      let promoFailures = 0;
      let promoHaltedReason: string | undefined;
      const promoNow = DateTime.utc();
      const promoCandidates = posts
        .filter((post) => isPromoReplyEligible(account, post, promoNow))
        .sort((a, b) =>
          b.score - a.score ||
          (b.metrics.impressions ?? 0) - (a.metrics.impressions ?? 0),
        );
      const lastSuccessfulReplyAt = promoCandidates.length > 0
        ? await getLastSuccessfulPromoReplyTime(account)
        : null;
      // Respect per-account Amazon limits; do not bypass its cooldown for a
      // second reply in the same sync (the legacy behavior could burst ads).
      const maxAmazonRepliesThisSync = Math.min(
        MAX_PROMO_REPLIES_PER_SYNC,
        account.promoReplyDailyLimit ?? MAX_PROMO_REPLIES_PER_SYNC,
      );
      for (const post of promoCandidates) {
        if (
          promoReplies >= maxAmazonRepliesThisSync ||
          promoAttempts >= maxAmazonRepliesThisSync ||
          promoHaltedReason
        ) break;
        const attempt = await maybePromoReply(account, post, promoNow, {
          ignoreCooldown: false,
          lastSuccessfulReplyAt,
        });
        if (attempt.attempted) promoAttempts += 1;
        if (attempt.outcome === "posted") promoReplies += 1;
        if (attempt.outcome === "failed") promoFailures += 1;
        if (attempt.haltAccount) {
          promoHaltedReason = attempt.reason ?? "provider_unavailable";
        }
      }

      // Affiliate Offer replies use the same high-performing parent posts but a
      // separate offer catalog and attribution path. Unlike the legacy Amazon
      // flow, all creation/publish gates are revalidated inside the service.
      let affiliateOfferReplies = 0;
      let affiliateOfferAttempts = 0;
      let affiliateOfferFailures = 0;
      let affiliateOfferHaltedReason: string | undefined;
      const affiliateCandidates = [...posts].sort((a, b) =>
        b.score - a.score ||
        (b.metrics.impressions ?? 0) - (a.metrics.impressions ?? 0),
      );
      for (const post of affiliateCandidates) {
        if (
          affiliateOfferReplies >= MAX_PROMO_REPLIES_PER_SYNC ||
          affiliateOfferAttempts >= MAX_PROMO_REPLIES_PER_SYNC ||
          affiliateOfferHaltedReason
        ) break;
        const attempt = await maybeAffiliateOfferReply(account, post, promoNow);
        if (attempt.attempted) affiliateOfferAttempts += 1;
        if (attempt.outcome === "posted") affiliateOfferReplies += 1;
        if (attempt.outcome === "failed") affiliateOfferFailures += 1;
        if (attempt.haltAccount) {
          affiliateOfferHaltedReason = attempt.reason ?? "provider_unavailable";
        }
        // A successful affiliate reply updates lastPromoReplyAt. Respect the
        // configured account cooldown rather than trying a second reply in the
        // same sync; the daily limit can be reached on a later sync.
        if (
          attempt.outcome === "posted" &&
          (account.promoReplyCooldownMinutes ?? 60) > 0
        ) break;
      }

      if (payloads.length > 0) {
        const latest = payloads
          .map((item) => item.created_at)
          .sort()
          .at(-1);
        if (latest && (!account.sync_cursor || latest > account.sync_cursor)) {
          await updateAccountCursor(account, latest);
        }
      }

      return {
        accountId: account.id,
        handle: account.handle,
        ...(account.display_name ? { displayName: account.display_name } : {}),
        platform: account.platform,
        fetched: payloads.length,
        stored: posts.length,
        promoReplies,
        promoAttempts,
        promoFailures,
        ...(promoHaltedReason ? { promoHaltedReason } : {}),
        affiliateLinksReconciled,
        affiliateOfferReplies,
        affiliateOfferAttempts,
        affiliateOfferFailures,
        ...(affiliateOfferHaltedReason ? { affiliateOfferHaltedReason } : {}),
        debug: [
          ...debug,
          `Fetched payloads: ${payloads.length}`,
          `Selected for persistence: ${payloadsToPersist.length}`,
          `Stored posts: ${posts.length}`,
          `Promo replies posted: ${promoReplies}`,
          `Promo reply attempts: ${promoAttempts}`,
          `Promo reply failures: ${promoFailures}`,
          `Affiliate links reconciled: ${affiliateLinksReconciled}`,
          `Affiliate Offer replies posted: ${affiliateOfferReplies}`,
          `Affiliate Offer reply attempts: ${affiliateOfferAttempts}`,
          `Affiliate Offer reply failures: ${affiliateOfferFailures}`,
          ...(affiliateOfferHaltedReason
            ? [`Affiliate Offer replies halted: ${affiliateOfferHaltedReason}`]
            : []),
          ...(promoHaltedReason
            ? [`Promo replies halted: ${promoHaltedReason}`]
            : []),
        ],
      };

    } catch (error) {
      console.error("[Sync] Failed to sync account", account.id, error);
      return {
        accountId: account.id,
        handle: account.handle,
        ...(account.display_name ? { displayName: account.display_name } : {}),
        platform: account.platform,
        fetched,
        stored,
        error: error instanceof Error ? error.message : String(error),
        ...(isD1AdmissionBlocked(error) ? {d1AdmissionBlocked:true} : {}),
        debug:
          error instanceof Error && "debug" in error && Array.isArray(error.debug)
            ? (error.debug as string[])
            : [],
      };
    }
  }, account => ({
    accountId:account.id, handle:account.handle, platform:account.platform,
    ...(account.display_name ? {displayName:account.display_name} : {}),
    fetched:0, stored:0, error:"Deferred: shared D1 admission blocked",
    d1AdmissionBlocked:true, deferred:true, debug:[],
  }));
}




