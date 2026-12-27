import { adminDb } from "@/lib/firebase/admin";
import { isPerformanceLearningEnabled } from "@/lib/account-gates";
import { fetchThreadsPostInsights } from "@/lib/platforms/threads";
import { buildPerformanceSnapshotUpdate, hasUsablePerformanceSnapshot, hasCapturedThreadsInsights, selectPerformanceSnapshotWrites, isPerformanceSnapshotDue, performanceSnapshotCandidateBounds } from "@/lib/performance-snapshots";
import { getAccounts } from "@/lib/services/firestore.server";
import type { AccountDoc, PostDoc, PostPerformanceSnapshot } from "@/lib/types";
import type { PerformanceWindow } from "@/lib/performance-snapshots";

const MAX_CANDIDATES_PER_WINDOW = 500;

// A short age-window query, not a historical collection scan. In normal use
// this is a small fraction of the post collection for the connected accounts.
const MAX_WRITES_PER_BATCH = 400;
const API_CONCURRENCY = 3;

type DuePost = {
  ref: FirebaseFirestore.DocumentReference;
  post: PostDoc;
  window: PerformanceWindow;
};

type SnapshotWrite = {
  ref: FirebaseFirestore.DocumentReference;
  window: PerformanceWindow;
  snapshot: PostPerformanceSnapshot;
};

async function fetchDuePosts(
  now: Date,
  window: PerformanceWindow,
): Promise<DuePost[]> {
  const { from, until } = performanceSnapshotCandidateBounds(now, window);

  // Use the existing created_at index for a bounded candidate selection.
  // Exact elapsed age is evaluated below, independent of timezone spelling.
  const snapshot = await adminDb
    .collection("posts")
    .where("created_at", ">=", from)
    .where("created_at", "<", until)
    .orderBy("created_at", "asc")
    .limit(MAX_CANDIDATES_PER_WINDOW + 1)
    .get();

  if (snapshot.size > MAX_CANDIDATES_PER_WINDOW) {
    throw new Error(`Performance snapshot candidate limit exceeded for ${window}; no silent truncation`);
  }
  return snapshot.docs.map((doc) => ({
    ref: doc.ref,
    post: { id: doc.id, ...doc.data() } as PostDoc,
    window,
  })).filter(({ post }) => isPerformanceSnapshotDue(post.created_at, now, window));
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;

  const workers = Array.from(
    { length: Math.min(concurrency, values.length) },
    async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= values.length) return;
        results[index] = await mapper(values[index]);
      }
    },
  );

  await Promise.all(workers);
  return results;
}

async function commitSnapshotWrites(writes: SnapshotWrite[]): Promise<number> {
  let committed = 0;

  // Firestore limits each batch to 500 operations. Keep headroom below that
  // ceiling, and only issue a commit when successful API responses produced
  // something to persist.
  for (let offset = 0; offset < writes.length; offset += MAX_WRITES_PER_BATCH) {
    const chunk = writes.slice(offset, offset + MAX_WRITES_PER_BATCH);
    // The D1 commit already point-reads the affected documents; explicitly
    // reuse those reads for a CAS check before replacing invalid checkpoints.
    // No extra full-collection query or automatic conflict retry.
    committed += await adminDb.runTransaction(async tx => {
      const selected: Array<{ref:FirebaseFirestore.DocumentReference;fields:Record<string,PostPerformanceSnapshot>}>=[];
      for (const item of chunk) {
        const current=await tx.get(item.ref);
        if (!current.exists) continue;
        const post=current.data() as PostDoc;
        const fields=selectPerformanceSnapshotWrites(post.created_at,post.performance_snapshots,{[item.window]:item.snapshot});
        if(Object.keys(fields).length)selected.push({ref:item.ref,fields});
      }
      for(const item of selected)tx.update(item.ref,item.fields);
      return selected.length;
    },{maxAttempts:1});
  }

  return committed;
}

async function main() {
  const now = new Date();
  const allAccounts = await getAccounts();
  // Sequential reads avoid holding two 50k D1 reservations simultaneously.
  const due24h = await fetchDuePosts(now, "24h");
  const due72h = await fetchDuePosts(now, "72h");

  const eligibleAccounts = new Map<string, AccountDoc>(
    allAccounts
      .filter(
        (account) =>
          account.platform === "threads" &&
          account.connected !== false &&
          isPerformanceLearningEnabled(account) &&
          Boolean(account.token_meta?.access_token) &&
          Boolean(account.token_meta?.user_id),
      )
      .map((account) => [account.id, account]),
  );

  const duePosts = [...due24h, ...due72h].filter(({ post, window }) => {
    if (post.platform !== "threads" || !eligibleAccounts.has(post.account_id)) {
      return false;
    }
    // A list/legacy checkpoint must not block the direct Insights capture.
    // Keep the first valid direct observation, including zero Views.
    return !hasCapturedThreadsInsights(post.created_at, post.performance_snapshots?.[window], window);
  });

  const counts = {
    due24h: due24h.length,
    due72h: due72h.length,
    eligible: duePosts.length,
    attempted: 0,
    captured24h: 0,
    captured72h: 0,
    missingViews: 0,
    expiredBeforeCapture: 0,
    expiredDuringCapture: 0,
    failed: 0,
    written: 0,
  };

  const writes = await mapWithConcurrency(
    duePosts,
    API_CONCURRENCY,
    async ({ ref, post, window }): Promise<SnapshotWrite | null> => {
      const account = eligibleAccounts.get(post.account_id);
      if (!account) return null;
      if (!isPerformanceSnapshotDue(post.created_at, new Date(), window)) {
        counts.expiredBeforeCapture += 1;
        return null;
      }

      counts.attempted += 1;
      try {
        const metrics = await fetchThreadsPostInsights(
          account,
          post.platform_post_id,
        );
        const snapshot = buildPerformanceSnapshotUpdate(
          post.created_at,
          metrics,
          "views",
          new Date(),
          "threads_insights",
        )[window];

        // Timestamp the actual response, not the beginning of the job.
        // If the fixed-age window closed during the request, leave it missing.
        if (!snapshot) {
          counts.expiredDuringCapture += 1;
          return null;
        }
        if (!hasUsablePerformanceSnapshot(post.created_at, snapshot, window)) {
          // Do not mark the checkpoint complete when Meta did not return Views.
          // The next scheduled pass may retry while the age window is still open.
          counts.missingViews += 1;
          return null;
        }
        if (window === "24h") counts.captured24h += 1;
        else counts.captured72h += 1;

        return { ref, window, snapshot };
      } catch (error) {
        counts.failed += 1;
        const message =
          error instanceof Error ? error.message : String(error);
        console.warn(
          `[PerformanceSnapshots] ${window} failed for ${post.id}: ${message}`,
        );
        return null;
      }
    },
  );

  const successfulWrites = writes.filter(
    (write): write is SnapshotWrite => write !== null,
  );
  counts.written = await commitSnapshotWrites(successfulWrites);

  console.log("[PerformanceSnapshots] Summary", JSON.stringify(counts, null, 2));

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(
      summaryPath,
      [
        "## Threads performance snapshots",
        "",
        `- Due posts (24h / 72h): ${counts.due24h} / ${counts.due72h}`,
        `- Eligible missing checkpoints: ${counts.eligible}`,
        `- Insights API requests: ${counts.attempted}`,
        `- Captured (24h / 72h): ${counts.captured24h} / ${counts.captured72h}`,
        `- Captured without valid Views value: ${counts.missingViews}`,
        `- Age window closed before/during request: ${counts.expiredBeforeCapture}/${counts.expiredDuringCapture}`,
        `- D1 documents written: ${counts.written}`,
        `- API failures: ${counts.failed}`,
        "",
      ].join("\n"),
      "utf8",
    );
  }

  // A failed Insights request is visible to Actions and retried on the next
  // scheduled pass while its six-hour collection window remains open.
  if (counts.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[PerformanceSnapshots] Fatal error:", error);
  process.exit(1);
});
