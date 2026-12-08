import { DateTime } from "luxon";
import { adminDb } from "@/lib/firebase/admin";
import { getCharacterVersion } from "@/lib/character-version";
import { isPublishingEnabled } from "@/lib/account-gates";
import { getExternalPostObservations, getUsableDraftsByAccountId } from "@/lib/services/firestore.server";
import type { AccountDoc, DraftDoc, ExternalPostDoc, ExternalPostObservationDoc, PostDoc } from "@/lib/types";
import {
  BuzzHarnessPacketSchema,
  approvedInventoryLimit,
  buzzDraftTextHash,
  buzzFinalCopy,
  buzzPacketHash,
  buzzSourceReceipt,
  trigramSimilarity,
  validatedAuthorizationHashes,
  validateFinalCopyLength,
  validateBuzzHarnessPacket,
} from "@/lib/buzz-harness";

export interface BuzzHarnessAuthorization {
  runId: string;
  approvalHash: string;
}

async function existingTexts(accountId: string): Promise<string[]> {
  const [posts, drafts] = await Promise.all([
    adminDb.collection("posts").where("account_id", "==", accountId).limit(100).get(),
    adminDb.collection("drafts").where("target_account_id", "==", accountId).limit(100).get(),
  ]);
  const postTexts = posts.docs.map((doc) => String((doc.data() as PostDoc).text ?? ""));
  const draftTexts = drafts.docs.map((doc) => String((doc.data() as DraftDoc).text ?? ""));
  return [...postTexts, ...draftTexts].filter(Boolean);
}

/**
 * A run becomes save-eligible only after the server reads the live account
 * characters and canonical external_posts documents, then validates the
 * packet against those records. The returned hash binds the approval to the
 * exact packet, source snapshots, character versions and final copy.
 */
export async function submitBuzzHarnessRun(rawPacket: unknown) {
  const parsed = BuzzHarnessPacketSchema.safeParse(rawPacket);
  if (!parsed.success) {
    return {
      status: "rejected" as const,
      runId: null,
      reportHash: null,
      errors: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
      metrics: null,
    };
  }

  const packet = parsed.data;
  const runRef = adminDb.collection("buzz_harness_runs").doc(packet.runId);
  const existingRun = await runRef.get();
  if (existingRun.exists) {
    return {
      status: "rejected" as const,
      runId: packet.runId,
      reportHash: null,
      errors: ["runId already exists. Start a new run instead of overwriting an audit record."],
      metrics: null,
    };
  }

  const liveAccounts = new Map<string, {
    id: string;
    handle: string;
    platform: "x" | "threads";
    characterVersion: number;
    concept: string;
    neededDraftCount: number;
    inventoryLimit: number;
  }>();
  const liveAccountDocs = new Map<string, AccountDoc>();
  const existingTextsByAccount = new Map<string, string[]>();

  await Promise.all(packet.accounts.map(async (profile) => {
    const snap = await adminDb.collection("accounts").doc(profile.accountId).get();
    if (!snap.exists) return;
    const account = { id: snap.id, ...snap.data() } as AccountDoc;
    const version = getCharacterVersion(account);
    const inventoryLimit = approvedInventoryLimit(packet.schemaVersion, "manualInventoryLimit" in profile ? profile.manualInventoryLimit : undefined);
    // Count up to the approved ceiling, not the default automatic stock of five.
    // At or above the ceiling the gap is zero, just as in the save transaction.
    const usableDrafts = await getUsableDraftsByAccountId(profile.accountId, version, inventoryLimit);
    const neededDraftCount = Math.max(0, inventoryLimit - usableDrafts.length);
    liveAccounts.set(profile.accountId, {
      id: account.id,
      handle: account.handle,
      platform: account.platform,
      characterVersion: version,
      concept: account.concept ?? "",
      neededDraftCount,
      inventoryLimit,
    });
    liveAccountDocs.set(profile.accountId, account);
    existingTextsByAccount.set(profile.accountId, await existingTexts(profile.accountId));
  }));

  const sourceIds = Array.from(new Set(packet.observations.map((item) => item.externalPostId)));
  const sourcePosts = new Map<string, ExternalPostDoc>();
  await Promise.all(sourceIds.map(async (id) => {
    const snap = await adminDb.collection("external_posts").doc(id).get();
    if (snap.exists) sourcePosts.set(id, { id: snap.id, ...snap.data() } as ExternalPostDoc);
  }));
  const sourceObservations = await getExternalPostObservations(sourceIds);

  const validation = validateBuzzHarnessPacket({
    packet,
    liveAccounts,
    sourcePosts,
    sourceObservations,
    existingTextsByAccount,
  });

  // Require the server readback and the packet to agree on every final draft
  // target. A candidate-only packet cannot create a save permission.
  for (const profile of packet.accounts) {
    const live = liveAccountDocs.get(profile.accountId);
    if (!live) {
      validation.errors.push(`No live account snapshot was available for ${profile.accountId}.`);
      continue;
    }
    if (!isPublishingEnabled(live)) {
      validation.errors.push(`Account ${profile.accountId} is not currently publishing-enabled; do not replenish it.`);
    }
  }
  for (const draft of packet.drafts) {
    const live = liveAccountDocs.get(draft.accountId);
    if (!live) {
      validation.errors.push(`No live account snapshot was available for draft target ${draft.accountId}.`);
    } else {
      const lengthError = validateFinalCopyLength(live, buzzFinalCopy(draft.text, draft.hashtags ?? []));
      if (lengthError) validation.errors.push(`Draft ${draft.candidateId}: ${lengthError}`);
    }
  }
  validation.passed = validation.errors.length === 0;

  const createdAt = DateTime.utc().toISO()!;
  const sourceReceipts = sourceIds
    .map((id) => sourcePosts.get(id))
    .filter((post): post is ExternalPostDoc => Boolean(post))
    .map(buzzSourceReceipt)
    .sort((a, b) => a.id.localeCompare(b.id));
  const observationReceipts = sourceIds
    .flatMap((id) => sourceObservations.get(id) ?? [])
    .filter((receipt) => packet.searchClusters.some((cluster) =>
      cluster.sourcePostIds.includes(receipt.external_post_id) &&
      cluster.discoveryQueryId === receipt.discovery_query_id &&
      cluster.searchKeyword.trim().toLowerCase() === receipt.search_keyword.trim().toLowerCase() &&
      (
        (cluster.origin === "blind_discovery" && receipt.discovery_origin === "blind_discovery") ||
        (cluster.origin === "seed_followup" && receipt.discovery_origin === "account_keyword")
      )
    ))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((receipt: ExternalPostObservationDoc) => ({ ...receipt }));
  const accountReceipts = Array.from(liveAccounts.values())
    .map((account) => ({
      accountId: account.id,
      handle: account.handle,
      platform: account.platform,
      characterVersion: account.characterVersion,
      conceptHash: buzzDraftTextHash(account.concept),
      neededDraftCount: account.neededDraftCount,
      inventoryLimit: account.inventoryLimit,
    }))
    .sort((a, b) => a.accountId.localeCompare(b.accountId));
  const packetHash = buzzPacketHash(packet);
  const reportHash = buzzPacketHash({
    packetHash,
    sourceReceipts,
    observationReceipts,
    accountReceipts,
    metrics: validation.metrics,
    errors: validation.errors,
  });
  const approvedDraftsByAccount: Record<string, Array<{
    textHash: string;
    candidateId: string;
    sourcePostIds: string[];
    characterVersion: number;
    topicTag?: string | null;
  }>> = {};

  if (validation.passed) {
    for (const draft of packet.drafts) {
      (approvedDraftsByAccount[draft.accountId] ??= []).push({
        textHash: buzzDraftTextHash(buzzFinalCopy(draft.text, draft.hashtags ?? [])),
        candidateId: draft.candidateId,
        sourcePostIds: [...draft.sourcePostIds].sort(),
        characterVersion: draft.characterVersion,
        topicTag: draft.topicTag ?? null,
      });
    }
  }

  await runRef.create({
    runId: packet.runId,
    schemaVersion: packet.schemaVersion,
    status: validation.passed ? "awaiting_review" : "rejected",
    reportHash,
    packetHash,
    writerId: packet.writerId,
    model: packet.model,
    createdAt,
    expiresAt: DateTime.utc().plus({ hours: 24 }).toISO(),
    errors: validation.errors,
    warnings: validation.warnings,
    metrics: validation.metrics,
    accountReceipts,
    sourceReceipts,
    observationReceipts,
    approvedDraftsByAccount,
    blindReviewQueue: validation.passed
      ? packet.drafts.map((draft) => {
          const target = liveAccounts.get(draft.accountId);
          const sourceItems = draft.sourcePostIds
            .map((id) => sourcePosts.get(id))
            .filter((post): post is ExternalPostDoc => Boolean(post))
            .map((post) => ({
              id: post.id,
              authorHandle: post.author_handle ?? null,
              text: post.text,
              url: post.url ?? null,
              createdAt: post.created_at,
            }));
          return {
            accountId: draft.accountId,
            targetContext: target ? { handle: target.handle, platform: target.platform, concept: target.concept } : null,
            objective: draft.objective,
            text: buzzFinalCopy(draft.text, draft.hashtags ?? []),
            topicTag: draft.topicTag ?? null,
            textHash: buzzDraftTextHash(buzzFinalCopy(draft.text, draft.hashtags ?? [])),
            sourceItems,
          };
        })
      : [],
    consumedAccountIds: [],
  });

  return {
    status: validation.passed ? "awaiting_review" as const : "rejected" as const,
    runId: packet.runId,
    reportHash: validation.passed ? reportHash : null,
    errors: validation.errors,
    warnings: validation.warnings,
    metrics: validation.metrics,
    nextAction: validation.passed
      ? "Writer quality gates and live server validation passed. Call approve_buzz_harness_run for exact-copy save authorization; no external model review is required."
      : "Do not save drafts. Fix the listed failures, create a new runId, and submit a new packet.",
  };
}

/** Retain the legacy optional arguments for callers with cached schemas.
 * They no longer initiate an external review or reopen a failed run. */
export async function approveBuzzHarnessRun(args: {
  runId: string;
  reportHash: string;
  retryAvailabilityFailure?: boolean;
  expectedPacketHash?: string;
}) {
  const runRef = adminDb.collection("buzz_harness_runs").doc(args.runId);
  return adminDb.runTransaction(async (transaction) => {
    const snap = await transaction.get(runRef);
    if (!snap.exists) throw new Error("Buzz Harness run not found.");
    const run = snap.data() ?? {};
    if (args.expectedPacketHash !== undefined && args.expectedPacketHash !== run.packetHash) throw new Error("Buzz Harness packet hash mismatch.");
    const hashes = validatedAuthorizationHashes(run, args.reportHash, Date.now());
    const approvalHash = buzzPacketHash({ runId: args.runId, reportHash: args.reportHash, packetHash: run.packetHash, mode: "writer_quality_and_server_validation", hashes });
    const now = DateTime.utc().toISO();
    transaction.update(runRef, {
      status: "approved", approvalHash,
      reviewerReceipt: { reviewerProvider: "none", reviewerMode: "writer_quality_and_server_validation", independentReview: false, reviewedDraftCount: hashes.length, writerId: run.writerId, writerModel: run.model, errors: [] },
      reviewCompletedAt: now, updatedAt: now,
    });
    return { status: "approved" as const, runId: args.runId, approvalHash, reviewerProvider: "none", reviewerModel: null, independentReview: false, reviewedDraftCount: hashes.length, errors: [] as string[], nextAction: "Writer quality gates and live server validation passed. Save the exact approved drafts; no independent model review was performed." };
  });
}

export async function getBuzzHarnessRun(runId: string) {
  const snap = await adminDb.collection("buzz_harness_runs").doc(runId).get();
  if (!snap.exists) return { found: false as const, runId };
  const run = snap.data() ?? {};
  const manifests = (run.approvedDraftsByAccount ?? {}) as Record<string, Array<{
    textHash: string;
    candidateId: string;
    sourcePostIds: string[];
    characterVersion: number;
    topicTag?: string | null;
  }>>;
  return {
    found: true as const,
    runId,
    status: run.status ?? "unknown",
    reportHash: run.reportHash ?? null,
    approvalHash: run.approvalHash ?? null,
    writerId: run.writerId ?? null,
    model: run.model ?? null,
    createdAt: run.createdAt ?? null,
    expiresAt: run.expiresAt ?? null,
    errors: Array.isArray(run.errors) ? run.errors : [],
    warnings: Array.isArray(run.warnings) ? run.warnings : [],
    metrics: run.metrics ?? null,
    accountReceipts: Array.isArray(run.accountReceipts) ? run.accountReceipts : [],
    sourceReceipts: Array.isArray(run.sourceReceipts) ? run.sourceReceipts : [],
    approvedDraftsByAccount: manifests,
    // Expose neutral account context, raw reference posts, objective and exact copy.
    // Never expose author rationale, candidate explanation, mechanism notes or gate notes.
    blindReviewQueue: Array.isArray(run.blindReviewQueue) ? run.blindReviewQueue : [],
    reviewerReceipt: run.reviewerReceipt ?? null,
    reviewFailure: run.reviewFailure ?? null,
    packetHash: run.packetHash ?? null,
    transportReviewRetries: Number(run.transportReviewRetries ?? 0),
    reviewAvailabilityGroup: run.reviewAvailabilityGroup ?? null,
    consumedAccountIds: Array.isArray(run.consumedAccountIds) ? run.consumedAccountIds : [],
    updatedAt: run.updatedAt ?? null,
  };
}

export function assertBuzzDraftSimilarityFree(text: string, existingTexts: string[]) {
  return !existingTexts.some((existing) => trigramSimilarity(text, existing) >= 0.82);
}
