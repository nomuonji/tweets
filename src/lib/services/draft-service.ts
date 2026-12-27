import { findOwnedContentUrl } from "@/lib/owned-content-attribution";
import { hasExperimentSourceLeak } from "@/lib/experiment-copy-boundary";
import { DateTime } from "luxon";
import { adminDb } from "@/lib/firebase/admin";
import { getCharacterVersion } from "@/lib/character-version";
import { extractPattern } from "@/lib/pattern";
import { normalizeThreadsTopicTag } from "@/lib/threads-topic-tag";
import type { DraftDoc, DraftProvenance } from "@/lib/types";
import type { BuzzHarnessAuthorization } from "@/lib/services/buzz-harness-service";
import { validateFinalCopyLength, approvedInventoryLimit, buzzDraftTextHash, buzzFinalCopy, buzzPacketHash, buzzSourceReceipt } from "@/lib/buzz-harness";
import { buildWriterFeedback } from "@/lib/writer-feedback";
import { isPerformanceLearningEnabled, isPublishingEnabled } from "@/lib/account-gates";
import type { ExternalPostDoc } from "@/lib/types";

// Ordinary lightweight Writer buffer. Keep per-packet and run limits separate.
export const MAX_AGENT_DRAFTS = 15;
export function lightweightWriterGap(usable: number): number {
  return Math.max(0, MAX_AGENT_DRAFTS - usable);
}

export function normalizedDraftText(value: string) {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

export function draftTextWithHashtags(text: string, hashtags: string[] = []) {
  const tags = hashtags.map((tag) => tag.startsWith("#") ? tag : `#${tag}`);
  return [text.trim(), ...tags].filter(Boolean).join(" ");
}

export function trigramSimilarity(left: string, right: string) {
  const grams = (value: string) => {
    const normalized = `  ${normalizedDraftText(value)}  `;
    return new Set(Array.from({ length: Math.max(0, normalized.length - 2) }, (_, i) => normalized.slice(i, i + 3)));
  };
  const a = grams(left); const b = grams(right);
  if (!a.size && !b.size) return 1;
  let common = 0; a.forEach((gram) => { if (b.has(gram)) common += 1; });
  return (2 * common) / (a.size + b.size);
}

export type NewDraftInput = {
  text: string;
  hashtags?: string[];
  createdBy?: string;
  generatedBy?: string;
  overwriteSimilar?: boolean;
  affiliate?: { productId: string; creativeAssetId?: string };
  ownedContent?: { itemId: string };
  /** Optional Threads topic tag; stored separately from hashtags. */
  topicTag?: string;
  /** 型/ネタ attribution for later analysis. Optional for manual drafts. */
  provenance?: DraftProvenance;
};

export async function createAgentDrafts(
  accountId: string, expectedCharacterVersion: number, inputs: NewDraftInput[],
  harnessAuthorization?: BuzzHarnessAuthorization,
): Promise<DraftDoc[]> {
  return createDrafts(accountId, expectedCharacterVersion, inputs, harnessAuthorization);
}

// Owner-authorized replenishment: no editorial approval required, but only the
// existing claimed Relay packet can authorize this separate save path.
export async function createLightweightRelayDrafts(
  accountId: string, expectedCharacterVersion: number, inputs: NewDraftInput[], packetId: string,
): Promise<DraftDoc[]> {
  return createDrafts(accountId, expectedCharacterVersion, inputs, undefined, packetId);
}

async function createDrafts(
  accountId: string,
  expectedCharacterVersion: number,
  inputs: NewDraftInput[],
  harnessAuthorization?: BuzzHarnessAuthorization,
  lightweightPacketId?: string,
): Promise<DraftDoc[]> {
  if (!lightweightPacketId && (!harnessAuthorization?.runId || !/^[a-f0-9]{64}$/.test(harnessAuthorization.approvalHash))) {
    throw new Error("A server-issued Buzz Harness approvalHash is mandatory. Submitting an evidence packet alone does not authorize draft saving.");
  }
  if (inputs.length < 1 || inputs.length > 10) throw new Error("1〜10件の下書きを指定してください。");
  const accountRef = adminDb.collection("accounts").doc(accountId);
  return adminDb.runTransaction(async (transaction) => {
    const accountSnap = await transaction.get(accountRef);
    if (!accountSnap.exists) throw new Error("Account not found.");
    const account = accountSnap.data() ?? {};
    if (!isPublishingEnabled(account)) throw new Error("Account is not currently publishing-enabled; refusing draft replenishment.");
    const version = getCharacterVersion(account);
    if (version !== expectedCharacterVersion) throw new Error("character_version conflict: regenerate from current account guidance.");
    const draftSnap = await transaction.get(adminDb.collection("drafts").where("target_account_id", "==", accountId));
    const usable = draftSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as DraftDoc)
      .filter((draft) => (draft.status === "draft" || draft.status === "scheduled") && (draft.character_version ?? 1) === version);
    // The approved immutable account receipt defines manual capacity; ordinary Relay uses its own shared stock ceiling.
    const existing = draftSnap.docs.map((doc) => doc.data() as DraftDoc);
    const affiliateProductIds = Array.from(new Set(inputs.map((input) => input.affiliate?.productId?.trim().toUpperCase()).filter((value): value is string => Boolean(value))));
    for (const productId of affiliateProductIds) {
      const productSnap = await transaction.get(adminDb.collection("products").doc(productId));
      if (!productSnap.exists) throw new Error("Affiliate product not found: " + productId);
    }

    const ownedContentIds = Array.from(new Set(
      inputs
        .map((input) => input.ownedContent?.itemId?.trim())
        .filter((value): value is string => Boolean(value)),
    ));
    const ownedContentById = new Map<string, {
      itemId: string;
      sourceId: string;
      canonicalUrl: string;
      sourceType: "website" | "note" | "newsletter" | "other";
    }>();
    for (const itemId of ownedContentIds) {
      const itemSnap = await transaction.get(adminDb.collection("owned_content_items").doc(itemId));
      if (!itemSnap.exists) throw new Error("Owned content item not found: " + itemId);
      const item = itemSnap.data() ?? {};
      if (item.status !== "active") throw new Error("Owned content item is not active: " + itemId);
      const sourceId = String(item.source_id ?? "").trim();
      const canonicalUrl = String(item.canonical_url ?? "").trim();
      if (!sourceId || !canonicalUrl) throw new Error("Owned content item is missing source_id or canonical_url: " + itemId);
      if (Array.isArray(item.allowed_account_ids) && item.allowed_account_ids.length > 0 && !item.allowed_account_ids.includes(accountId)) {
        throw new Error("Owned content item is not allowed for this account: " + itemId);
      }

      const sourceSnap = await transaction.get(adminDb.collection("owned_content_sources").doc(sourceId));
      if (!sourceSnap.exists) throw new Error("Owned content source not found: " + sourceId);
      const source = sourceSnap.data() ?? {};
      if (source.status !== "active") throw new Error("Owned content source is not active: " + sourceId);
      if (Array.isArray(source.allowed_account_ids) && source.allowed_account_ids.length > 0 && !source.allowed_account_ids.includes(accountId)) {
        throw new Error("Owned content source is not allowed for this account: " + sourceId);
      }
      if (Array.isArray(source.allowed_platforms) && source.allowed_platforms.length > 0 && !source.allowed_platforms.includes(account.platform)) {
        throw new Error("Owned content source is not allowed on this platform: " + sourceId);
      }
      const sourceType = String(source.source_type ?? "") as "website" | "note" | "newsletter" | "other";
      if (!["website", "note", "newsletter", "other"].includes(sourceType)) {
        throw new Error("Owned content source has an unsupported source_type: " + sourceId);
      }
      ownedContentById.set(itemId, { itemId, sourceId, canonicalUrl, sourceType });
    }
    // The harness record is written only by submit_buzz_harness_run after live
    // account + canonical external-post readback and all editorial gates pass.
    // Bind this save to the exact approved text hashes; no edits after review.
    const skippedDrafts: Array<{ index: number; reason: string }> = [];
    let completeSave: (drafts: DraftDoc[], now: string) => void;
    if (lightweightPacketId) {
      const packetRef = adminDb.collection("buzz_fallback_packets").doc(lightweightPacketId);
      const packetSnap = await transaction.get(packetRef);
      const packet = packetSnap.get("lightweightWriterPacket");
      if (account.platform !== "threads" || packetSnap.get("status") !== "processing" || packetSnap.get("staged_by") !== "chatgpt-routine-worker" || !packet || packet.runId !== lightweightPacketId || packet.accountId !== accountId || packet.characterVersion !== version || !Array.isArray(packet.drafts) || JSON.stringify(packet.drafts.map((d: {text: string}) => d.text)) !== JSON.stringify(inputs.map(d => d.text)) || inputs.some(d => d.overwriteSimilar || d.affiliate || d.ownedContent || d.topicTag || (d.hashtags?.length ?? 0) > 0)) {
        throw new Error("Lightweight Relay packet authorization mismatch.");
      }
      completeSave = (drafts, now) => transaction.update(packetRef, {
        status: drafts.length > 0 ? "completed" : "needs_attention", completed_at: now, updated_at: now, lease_until: null,
        save_mode: "lightweight", saved_accounts: [{ accountId, count: drafts.length, draftIds: drafts.map(d => d.id) }],
        skipped_drafts: skippedDrafts, last_error: drafts.length ? null : "No eligible draft: " + skippedDrafts.map(d => d.reason).join(", "),
      });
    } else {
    if (!harnessAuthorization) throw new Error("Missing Harness authorization.");
    const harnessRef = adminDb.collection("buzz_harness_runs").doc(harnessAuthorization.runId);
    const harnessSnap = await transaction.get(harnessRef);
    if (!harnessSnap.exists) throw new Error("Buzz Harness approval not found.");
    const harness = harnessSnap.data() ?? {};
    if (harness.approvalHash !== harnessAuthorization.approvalHash) throw new Error("Buzz Harness approvalHash mismatch.");
    if (!["approved", "partially_consumed"].includes(String(harness.status))) throw new Error("Buzz Harness run has not passed the save authorization stage.");
    if (Date.parse(String(harness.expiresAt ?? "")) <= Date.now()) throw new Error("Buzz Harness approval expired; rerun the evidence and review stages.");
    const consumedAccountIds = Array.isArray(harness.consumedAccountIds) ? harness.consumedAccountIds as string[] : [];
    if (consumedAccountIds.includes(accountId)) throw new Error("This account has already consumed its drafts from the approved Buzz Harness run.");
    const approvedDraftsByAccount = (harness.approvedDraftsByAccount ?? {}) as Record<string, Array<{ textHash: string; candidateId: string; sourcePostIds: string[]; characterVersion: number; topicTag?: string | null }>>;
    const approvedForAccount = approvedDraftsByAccount[accountId];
    if (!Array.isArray(approvedForAccount) || approvedForAccount.length !== inputs.length) {
      throw new Error("Draft count does not match the Buzz Harness approval for this account.");
    }
    const accountReceipt = Array.isArray(harness.accountReceipts)
      ? (harness.accountReceipts as Array<{ accountId?: string; handle?: string; platform?: string; characterVersion?: number; conceptHash?: string; neededDraftCount?: number; inventoryLimit?: number }>).find((item) => item.accountId === accountId)
      : undefined;
    const inventoryLimit = approvedInventoryLimit(harness.schemaVersion, accountReceipt?.inventoryLimit);
    const currentGap = Math.max(0, inventoryLimit - usable.length);
    if (inputs.length > currentGap) throw new Error(`Approved character version inventory is capped at ${inventoryLimit}.`);
    if (
      !accountReceipt ||
      accountReceipt.characterVersion !== version ||
      version !== expectedCharacterVersion ||
      accountReceipt.handle !== account.handle ||
      accountReceipt.platform !== account.platform ||
      accountReceipt.conceptHash !== buzzDraftTextHash(String(account.concept ?? "")) ||
      accountReceipt.neededDraftCount !== currentGap
    ) {
      throw new Error("Buzz Harness account, persona or inventory receipt is stale. Rerun research and review.");
    }

    // Re-read every source used by this account in the same transaction as the
    // draft save. A resync/edit after approval invalidates the reviewed evidence.
    const expectedSourceReceipts = Array.isArray(harness.sourceReceipts)
      ? harness.sourceReceipts as Array<Record<string, unknown> & { id?: string }>
      : [];
    const accountSourceIds = Array.from(new Set(approvedForAccount.flatMap((item) => item.sourcePostIds))).sort();
    for (const sourceId of accountSourceIds) {
      const expectedReceipt = expectedSourceReceipts.find((receipt) => receipt.id === sourceId);
      if (!expectedReceipt) throw new Error("Buzz Harness source receipt is missing; rerun research and review.");
      const sourceSnap = await transaction.get(adminDb.collection("external_posts").doc(sourceId));
      if (!sourceSnap.exists) throw new Error("A reviewed external source was deleted; rerun research and review.");
      const currentSource = { id: sourceSnap.id, ...sourceSnap.data() } as ExternalPostDoc;
      if (buzzPacketHash(buzzSourceReceipt(currentSource)) !== buzzPacketHash(expectedReceipt)) {
        throw new Error("A reviewed external source changed after review; rerun research and review.");
      }
    }

    const expectedByHash = new Map(approvedForAccount.map((item) => [item.textHash, item]));
    for (const input of inputs) {
      if (input.overwriteSimilar === true) throw new Error("overwriteSimilar is prohibited for Buzz Harness-approved drafts.");
      const textHash = buzzDraftTextHash(buzzFinalCopy(input.text, input.hashtags ?? []));
      const approved = expectedByHash.get(textHash);
      if (!approved) throw new Error("Final copy or hashtags were edited after Buzz Harness review, or were not approved.");
      if (approved.characterVersion !== version) throw new Error("Approved draft character version does not match the live account.");
      if ((approved.topicTag ?? null) !== (input.topicTag ?? null)) throw new Error("Threads topicTag differs from the reviewed draft metadata.");
      if (input.provenance?.buzzRunId !== harnessAuthorization.runId) throw new Error("Draft provenance must reference the approving Buzz Harness run.");
      if (input.provenance?.candidateId !== approved.candidateId) throw new Error("Draft candidateId does not match the approving Buzz Harness run.");
      const actualSources = [...(input.provenance?.externalPostIds ?? [])].sort();
      const approvedSources = [...approved.sourcePostIds].sort();
      if (JSON.stringify(actualSources) !== JSON.stringify(approvedSources)) {
        throw new Error("Draft externalPostIds do not match the research sources approved by the Buzz Harness.");
      }
      expectedByHash.delete(textHash);
    }
    if (expectedByHash.size > 0) throw new Error("One or more approved drafts were omitted from this account save.");

    completeSave = (_drafts, now) => {
      const updatedConsumed = [...consumedAccountIds, accountId];
      const fullyConsumed = Object.keys(approvedDraftsByAccount).every(id => updatedConsumed.includes(id));
      transaction.update(harnessRef, { consumedAccountIds: updatedConsumed, status: fullyConsumed ? "consumed" : "partially_consumed", updatedAt: now });
    };
    }

    const latestPosts = await transaction.get(
      adminDb.collection("posts").where("account_id", "==", accountId)
        .where("created_at", ">=", "1970-01-01T00:00:00Z").orderBy("created_at", "desc").limit(100),
    );
    const recent = latestPosts.docs.map(doc => doc.data());
    const latestPostTexts = recent
      .map(post => String(post.text ?? ""))
      .filter(Boolean);
    if (!lightweightPacketId) for (const input of inputs) {
      const normalizedInput = buzzFinalCopy(input.text, input.hashtags ?? []);
      for (const priorText of latestPostTexts) {
        if (trigramSimilarity(normalizedInput, priorText) >= 0.82) {
          throw new Error("A published post became too similar to this approved copy after review. Rerun the harness.");
        }
      }
    }

    const now = DateTime.utc().toISO()!;
    const feedback = lightweightPacketId && isPerformanceLearningEnabled(account)
      ? buildWriterFeedback(recent, accountId, version, now) : undefined;
    const drafts: DraftDoc[] = [];
    const selectedInputs = lightweightPacketId ? inputs.filter((input, index) => {
      const text = input.text.trim();
      const normalized = normalizedDraftText(text);
      const min = typeof account.minPostLength === "number" && account.minPostLength > 0 ? account.minPostLength : 0;
      const max = Math.min(typeof account.maxPostLength === "number" && account.maxPostLength > 0 ? account.maxPostLength : 500, 500);
      const reason = hasExperimentSourceLeak(accountId,text) ? "research_metadata" : !text || text.length < min || text.length > max ? "length" :
        existing.some(d => normalizedDraftText(draftTextWithHashtags(d.text, d.hashtags)) === normalized) || latestPostTexts.some(t => normalizedDraftText(t) === normalized) ? "exact_duplicate" : null;
      if (reason) { skippedDrafts.push({ index, reason }); return false; }
      return true;
    }) : inputs;
    for (const input of selectedInputs) {
      const text = input.text.trim(); const hashtags = input.hashtags ?? [];
      const index = inputs.indexOf(input);
      if (lightweightPacketId && drafts.length >= lightweightWriterGap(usable.length)) {
        skippedDrafts.push({ index, reason: "inventory_full" }); continue;
      }
      if (!text) throw new Error("Draft text is required.");
      if (input.topicTag !== undefined && account.platform !== "threads") {
        throw new Error("topicTag is only supported for Threads drafts.");
      }
      const topicTag = input.topicTag === undefined
        ? undefined
        : normalizeThreadsTopicTag(input.topicTag);
      if (input.topicTag !== undefined && !topicTag) {
        throw new Error("Threads topicTag must be 1–50 characters and cannot contain periods or ampersands.");
      }
      if (input.affiliate && input.ownedContent) throw new Error("A draft cannot be both affiliate-product and owned-content distribution.");
      const fullText = draftTextWithHashtags(text, hashtags);
      if (hasExperimentSourceLeak(accountId,fullText)) throw new Error("Native experiment copy contains research-source metadata; regenerate with eligible material, not stripped attribution.");
      const ownedContent = input.ownedContent ? ownedContentById.get(input.ownedContent.itemId.trim()) : undefined;
      if (input.ownedContent && !ownedContent) throw new Error("Owned content metadata could not be resolved.");
      const linkedOwnedUrl = ownedContent ? findOwnedContentUrl(fullText, ownedContent.canonicalUrl) : null;
      if (ownedContent && !linkedOwnedUrl) {
        throw new Error("Owned-content draft must contain the exact registered destination (optional UTM parameters allowed).");
      }
      const lengthError = validateFinalCopyLength(account, fullText);
      if (lengthError) throw new Error(lengthError);
      const normalized = normalizedDraftText(fullText);
      const duplicate = existing.find((candidate) => normalizedDraftText(draftTextWithHashtags(candidate.text, candidate.hashtags)) === normalized);
      if (duplicate) {
        if (lightweightPacketId) { skippedDrafts.push({ index, reason: "exact_duplicate" }); continue; }
        throw new Error("An identical draft already exists.");
      }
      const similar = existing.find((candidate) => trigramSimilarity(fullText, draftTextWithHashtags(candidate.text, candidate.hashtags)) >= 0.82);
      const similarPublished = !!lightweightPacketId && latestPostTexts.some(t => trigramSimilarity(fullText, t) >= 0.82);
      if (similar && !input.overwriteSimilar && !lightweightPacketId) throw new Error("A too-similar draft already exists; set overwriteSimilar only after reviewing it.");
      const ref = adminDb.collection("drafts").doc();
      const draft: DraftDoc = { id: ref.id, target_platform: account.platform as "x" | "threads", target_account_id: accountId, base_post_id: null, text, hashtags, status: "scheduled", schedule_time: null, published_at: null, created_by: input.createdBy ?? "agent", created_at: now, updated_at: now, similarity_warning: Boolean(similar) || similarPublished, character_version: version, generatedBy: input.generatedBy ?? "agent", ...(topicTag ? { topic_tag: topicTag } : {}), ...(input.affiliate ? { affiliate_product_id: input.affiliate.productId.trim().toUpperCase(), ...(input.affiliate.creativeAssetId?.trim() ? { affiliate_creative_id: input.affiliate.creativeAssetId.trim() } : {}) } : {}), ...(ownedContent ? { owned_content_item_id: ownedContent.itemId, owned_content_source_id: ownedContent.sourceId, owned_content_url: ownedContent.canonicalUrl, owned_content_source_type: ownedContent.sourceType } : {}), pattern: extractPattern(text), ...(input.provenance ? { provenance: input.provenance } : {}) };
      // Private draft metadata only. Never include this in text or attribution.
      if (feedback) draft.writerFeedback = feedback;
      transaction.set(ref, draft); existing.push(draft); drafts.push(draft);
    }
    completeSave(drafts, now);
    return drafts;
  });
}
