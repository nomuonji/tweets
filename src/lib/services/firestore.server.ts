import { createHash } from "node:crypto";
import { selectPerformanceSnapshotWrites } from "@/lib/performance-snapshots";
import { adminDb } from "@/lib/firebase/admin";
import type {D1DocumentSnapshot} from "@/lib/d1/firestore-compat";
import {
  AccountDoc,
  PostDoc,
  DraftDoc,
  Tip,
  RankingFilter,
  ExternalPostDoc,
  ExternalPostObservationDoc,
  ReferenceAccountDoc,
  PatternAnalysis,
} from "@/lib/types";
import { DateTime } from "luxon";
import { belongsToCharacterVersion } from "@/lib/character-version";
import { getRapidApiBudgetState } from "@/lib/services/usage-service";

// --- Account Functions ---
export async function getAccounts(includeCredentials = true): Promise<AccountDoc[]> {
    const snapshot = await adminDb.collection("accounts").orderBy("created_at", "asc").get();
    return snapshot.docs.map(doc => {
        const data = { ...((includeCredentials?doc.data():(doc as unknown as D1DocumentSnapshot).dataWithoutCredentials()) ?? {}) };
        delete data.promoReplyRate; // Legacy, ignored reply lottery setting.
        return { id: doc.id, ...data } as AccountDoc;
    });
}

export async function getAccount(id: string, includeCredentials = true): Promise<AccountDoc | null> {
    const doc = await adminDb.collection("accounts").doc(id).get();
    if (!doc.exists) {
        return null;
    }
    const data = { ...((includeCredentials?doc.data():(doc as unknown as D1DocumentSnapshot).dataWithoutCredentials()) ?? {}) };
    delete data.promoReplyRate; // Never expose an inert probability setting.
    return { id: doc.id, ...data } as AccountDoc;
}

// --- Post & Ranking Functions ---
export async function upsertPost(post: PostDoc): Promise<void> {
    const ref = adminDb.collection("posts").doc(post.id);
    const {performance_snapshots:incoming,...base} = post;
    if (!incoming || Object.keys(selectPerformanceSnapshotWrites(post.created_at,undefined,incoming)).length===0) {
      await ref.set(base,{merge:true});
      return;
    }
    // The D1 adapter already reads the document before every write. Reuse that
    // read inside the transaction so a concurrent capture cannot be overwritten.
    await adminDb.runTransaction(async tx=>{
      const current=await tx.get(ref);
      const previous=current.data() as PostDoc|undefined;
      const fields=selectPerformanceSnapshotWrites(previous?.created_at??post.created_at,previous?.performance_snapshots,incoming);
      tx.set(ref,base,{merge:true});
      if(Object.keys(fields).length)tx.update(ref,fields);
    },{maxAttempts:1});
}

export async function getTopPosts(
  filter: RankingFilter,
  options: { sort: "top" | "latest"; limit: number; page: number },
): Promise<{ posts: PostDoc[]; hasNext: boolean }> {
  let query = adminDb.collection("posts") as FirebaseFirestore.Query;

  if (filter.platform !== "all") {
    query = query.where("platform", "==", filter.platform);
  }
  if (filter.media_type !== "all") {
    query = query.where("media_type", "==", filter.media_type);
  }
  if (filter.accountId && filter.accountId !== "all") {
    query = query.where("account_id", "==", filter.accountId);
  }
  if (filter.period_days !== "all") {
    const startDate = DateTime.now().minus({ days: filter.period_days }).toISO();
    if (startDate) {
      query = query.where("created_at", ">=", startDate);
    }
  }

  const orderByField = options.sort === "latest" ? "created_at" : "score";
  query = query.orderBy(orderByField, "desc");

  const limit = options.limit > 0 ? options.limit : 50;
  const page = options.page > 0 ? options.page : 1;

  if (page > 1) {
    const startAfterSnapshot = await query.limit((page - 1) * limit).get();
    const lastVisible = startAfterSnapshot.docs[startAfterSnapshot.docs.length - 1];
    if (lastVisible) {
      query = query.startAfter(lastVisible);
    }
  }

  const snapshot = await query.limit(limit + 1).get();
  const posts = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PostDoc));

  const hasNext = posts.length > limit;
  if (hasNext) {
    posts.pop();
  }

  return { posts, hasNext };
}

export async function fetchTopPosts(accountId: string, limit: number): Promise<PostDoc[]> {
    try {
        const snapshot = await adminDb.collection("posts").where("account_id", "==", accountId).orderBy("score", "desc").limit(limit).get();
        return snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as PostDoc));
    } catch (error) {
        const message = (error as Error).message ?? "";
        if (!message.includes("requires an index")) throw error;
        const fallbackSnapshot = await adminDb
          .collection("posts")
          .where("account_id", "==", accountId)
          .limit(Math.max(limit * 3, 30))
          .get();
        const posts = fallbackSnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as PostDoc));
        return posts.sort((a, b) => b.score - a.score).slice(0, limit);
    }
}

export async function fetchRecentPosts(accountId: string, limit: number): Promise<PostDoc[]> {
    // Posts use ISO UTC strings. Explicitly constrain the scalar type/range
    // so the existing account/date index applies to both live view branches.
    // Never fall back to a misleading ID-ordered sample on a D1 failure.
    const snapshot = await adminDb.collection("posts").where("account_id", "==", accountId)
      .where("created_at", ">=", "1970-01-01T00:00:00Z").orderBy("created_at", "desc").limit(limit).get();
    return snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as PostDoc));
}

// --- External discovery ---
export async function getReferenceAccounts(
  accountIds: string[] = [],
): Promise<ReferenceAccountDoc[]> {
  if (accountIds.length === 0) return [];
  const snapshot = await adminDb
    .collection("reference_accounts")
    .where("status", "==", "approved")
    .get();
  const allowed = new Set(accountIds);
  return snapshot.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }) as ReferenceAccountDoc)
    .filter((account) => allowed.has(account.id));
}

export async function saveReferenceAccount(
  account: ReferenceAccountDoc,
): Promise<void> {
  await adminDb.collection("reference_accounts").doc(account.id).set(account, {
    merge: true,
  });
}

export async function getExternalPostsForAccount(
  account: AccountDoc,
  limit = 20,
): Promise<ExternalPostDoc[]> {
  const keywords = account.discoveryKeywords ?? [];
  const referenceAccountIds = account.referenceAccountIds ?? [];
  if (keywords.length === 0 && referenceAccountIds.length === 0) return [];

  const chunk = <T,>(values: T[], size: number) =>
    Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
      values.slice(index * size, (index + 1) * size),
    );
  const queryLimit = Math.max(limit * 3, 30);
  const queries: Promise<FirebaseFirestore.QuerySnapshot>[] = [];
  for (const group of chunk(keywords, 10)) {
    queries.push(
      adminDb
        .collection("external_posts")
        .where("search_keyword", "in", group)
        .limit(queryLimit)
        .get(),
    );
  }
  for (const group of chunk(referenceAccountIds, 10)) {
    queries.push(
      adminDb
        .collection("external_posts")
        .where("source_account_id", "in", group)
        .limit(queryLimit)
        .get(),
    );
  }

  const snapshots = await Promise.all(queries);
  const unique = new Map<string, ExternalPostDoc>();
  for (const snapshot of snapshots) {
    for (const doc of snapshot.docs) {
      unique.set(doc.id, { id: doc.id, ...doc.data() } as ExternalPostDoc);
    }
  }

  return Array.from(unique.values())
    .sort((a, b) => {
      const scoreA = a.engagement_rate ?? 0;
      const scoreB = b.engagement_rate ?? 0;
      return scoreB - scoreA;
    })
    .slice(0, limit);
}

export async function upsertExternalPost(post: ExternalPostDoc): Promise<void> {
  await adminDb.collection("external_posts").doc(post.id).set(post, {
    merge: true,
  });
}

/**
 * Read append-only acquisition receipts for a bounded set of external posts.
 * Firestore "in" queries are chunked to its ten-value limit.
 */
export async function getExternalPostObservations(
  externalPostIds: string[],
): Promise<Map<string, ExternalPostObservationDoc[]>> {
  const uniqueIds = Array.from(new Set(externalPostIds)).filter(Boolean);
  const groups = Array.from(
    { length: Math.ceil(uniqueIds.length / 10) },
    (_, index) => uniqueIds.slice(index * 10, (index + 1) * 10),
  );
  const snapshots = await Promise.all(groups.map((group) =>
    adminDb.collection("external_post_observations")
      .where("external_post_id", "in", group)
      .get(),
  ));
  const result = new Map<string, ExternalPostObservationDoc[]>();
  for (const snapshot of snapshots) {
    for (const doc of snapshot.docs) {
      const receipt = { id: doc.id, ...doc.data() } as ExternalPostObservationDoc;
      const list = result.get(receipt.external_post_id) ?? [];
      list.push(receipt);
      result.set(receipt.external_post_id, list);
    }
  }
  for (const [id, receipts] of Array.from(result.entries())) {
    receipts.sort((a: ExternalPostObservationDoc, b: ExternalPostObservationDoc) =>
      Date.parse(b.fetched_at) - Date.parse(a.fetched_at),
    );
    result.set(id, receipts.slice(0, 50));
  }
  return result;
}

export async function getPatternStats(
  accountId: string,
): Promise<PatternAnalysis | null> {
  const doc = await adminDb.collection("pattern_stats").doc(accountId).get();
  if (!doc.exists) return null;
  return doc.data() as PatternAnalysis;
}

export async function savePatternStats(
  accountId: string,
  analysis: PatternAnalysis,
): Promise<void> {
  await adminDb
    .collection("pattern_stats")
    .doc(accountId)
    .set({ ...analysis, account_id: accountId }, { merge: true });
}

// --- Draft Functions ---
/**
 * @deprecated Direct draft writes bypass the Buzz Editorial Harness.
 * Kept as a fail-closed compatibility symbol for old imports.
 */
export async function saveDraft(_draft: Omit<DraftDoc, 'id'> & { id?: string }): Promise<DraftDoc> {
    void _draft;
    throw new Error("Direct saveDraft is disabled. Use submit_buzz_harness_run and the harness-bound create_drafts tool.");
}

export async function getDraftsByAccountId(accountId: string): Promise<DraftDoc[]> {
    const snapshot = await adminDb.collection("drafts").where("target_account_id", "==", accountId).get();
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as DraftDoc));
}

export async function getUsableDraftsByAccountId(
  accountId: string,
  characterVersion: number,
  limit = 5,
  store = adminDb,
): Promise<DraftDoc[]> {
  const boundedLimit = Math.max(1, limit);
  // Do not limit before filtering by character version. Old drafts can occupy
  // the first N documents for either status, which made generation work report
  // fewer usable drafts than the write transaction (which correctly scans the
  // full account queue) and caused false replenishment attempts.
  // Only these two exact string states can be usable. The D1 query can
  // discard unrelated history before transport/pagination. Do not push down
  // character_version or limit: legacy decoded values (including version 1)
  // still need the same local interpretation and document-ID ordering.
  const snapshot = await store
    .collection("drafts")
    .where("target_account_id", "==", accountId)
    .where("status", "in", ["draft", "scheduled"])
    .get();

  return snapshot.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }) as DraftDoc)
    .filter((draft) => draft.status === "scheduled" || draft.status === "draft")
    .filter((draft) => belongsToCharacterVersion(draft, characterVersion))
    .slice(0, boundedLimit);
}

/**
 * Open-draft inventory for every account in one query.
 *
 * `getUsableDraftsByAccountId` scans an account's whole draft queue, so calling
 * it once per account turned a dashboard read into N queries. A single
 * status-filtered scan is enough because the queue is small by design
 * (publishing deletes drafts) and needs no composite index.
 */
export async function getOpenDraftInventory(): Promise<
  Map<string, DraftDoc[]>
> {
  const snapshot = await adminDb
    .collection("drafts")
    .where("status", "in", ["draft", "scheduled"])
    .get();
  const byAccount = new Map<string, DraftDoc[]>();
  for (const doc of snapshot.docs) {
    const draft = { id: doc.id, ...doc.data() } as DraftDoc;
    const accountId = draft.target_account_id;
    if (!accountId) continue;
    const list = byAccount.get(accountId) ?? [];
    list.push(draft);
    byAccount.set(accountId, list);
  }
  return byAccount;
}

function discoveryStateId(accountId: string, key: string): string {
  return `${accountId}__${createHash("sha1").update(key).digest("hex")}`;
}

/**
 * Last fetch time per discovery source.
 *
 * Freshness used to be derived by scanning up to 900 stored posts per account
 * on every run, just to find the newest `fetched_at`. One small doc per source
 * answers the same question with one read.
 */
export async function getDiscoveryState(
  accountId: string,
  keys: string[],
): Promise<Record<string, string>> {
  if (keys.length === 0) return {};
  const refs = keys.map((key) =>
    adminDb.collection("external_discovery_state").doc(discoveryStateId(accountId, key)),
  );
  const snapshots = await adminDb.getAll(...refs);
  const result: Record<string, string> = {};
  snapshots.forEach((snapshot, index) => {
    if (!snapshot.exists) return;
    const fetchedAt = snapshot.get("last_fetched_at");
    if (typeof fetchedAt === "string" && fetchedAt) {
      result[keys[index]] = fetchedAt;
    }
  });
  return result;
}

export async function saveDiscoveryState(
  accountId: string,
  key: string,
  fetchedAt: string,
): Promise<void> {
  await adminDb
    .collection("external_discovery_state")
    .doc(discoveryStateId(accountId, key))
    .set(
      {
        account_id: accountId,
        source_key: key,
        last_fetched_at: fetchedAt,
        updated_at: fetchedAt,
      },
      { merge: true },
    );
}

export async function listDrafts(accountId?: string): Promise<DraftDoc[]> {
    let query = adminDb.collection("drafts").orderBy("updated_at", "desc");
    if (accountId) {
        query = query.where("target_account_id", "==", accountId);
    }
    const snapshot = await query.limit(50).get();
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as DraftDoc));
}

// --- Tip Functions ---
export async function getAllTips(): Promise<Tip[]> {
    const snapshot = await adminDb.collection("tips").orderBy("created_at", "desc").get();
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Tip));
}

// --- Usage Functions ---
export async function getRapidApiUsage() {
    return getRapidApiBudgetState();
}

// --- Dashboard Specific Functions ---
export async function getAccountDashboardData(accountId: string) {
    const [recentPosts, topPosts] = await Promise.all([
        fetchRecentPosts(accountId, 5),
        getTopPosts({ accountId, platform: 'all', media_type: 'all', period_days: 'all' }, { sort: 'top', limit: 1, page: 1 }),
    ]);

    const postCountSnap = await adminDb.collection("posts").where("account_id", "==", accountId).count().get();

    return {
        stats: {
            postCount: postCountSnap.data().count,
            bestPost: topPosts.posts[0] || null,
        },
        recentPosts,
    };
}
