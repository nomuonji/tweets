import { hasExperimentSourceLeak } from "@/lib/experiment-copy-boundary";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ExternalPostDoc, ExternalPostObservationDoc } from "@/lib/types";

const isoDate = z.string().datetime({ offset: true });
const shortText = z.string().trim().min(8).max(1200);
const sourceIds = z.array(z.string().trim().min(1).max(160)).min(1).max(12);
const passNote = z.object({
  pass: z.literal(true),
  note: z.string().trim().min(40).max(800),
});

const accountSchema = z.object({
  accountId: z.string().trim().min(1).max(160),
  handle: z.string().trim().min(1).max(200),
  platform: z.enum(["x", "threads"]),
  characterVersion: z.number().int().min(1),
  concept: z.string().trim().min(40).max(12000),
  capturedAt: isoDate,
  neededDraftCount: z.number().int().min(1).max(1000),
  /** Explicit manual research inventory ceiling; absent means ordinary five. */
  manualInventoryLimit: z.number().int().min(5).max(1000).optional(),
});

const searchClusterSchema = z.object({
  id: z.string().trim().min(1).max(80),
  searchKeyword: z.string().trim().min(2).max(160),
  /** Must match the query identity recorded by the server-side collector. */
  discoveryQueryId: z.string().trim().min(8).max(240),
  query: z.string().trim().min(4).max(500),
  acquisitionLane: z.enum(["Top", "Latest", "mixed"]),
  origin: z.enum(["seed_followup", "blind_discovery"]),
  sourcePostIds: sourceIds,
  observation: z.string().trim().min(30).max(1200),
});

const observationSchema = z.object({
  externalPostId: z.string().trim().min(1).max(160),
  clusterId: z.string().trim().min(1).max(80),
  whyItMatters: z.string().trim().min(30).max(1000),
});

const mechanismSchema = z.object({
  id: z.string().trim().min(1).max(80),
  sourcePostIds: sourceIds,
  audienceSituation: shortText,
  ordinaryReaction: shortText,
  attentionTrigger: shortText,
  immediateReward: shortText,
  socialUse: shortText,
  counterexample: z.string().trim().min(30).max(1000),
  transferableMechanism: shortText,
  transferContexts: z.array(shortText).min(2).max(6),
  confidence: z.enum(["low", "medium", "high"]),
});

const candidateSchema = z.object({
  id: z.string().trim().min(1).max(100),
  accountId: z.string().trim().min(1).max(160),
  mechanismId: z.string().trim().min(1).max(80),
  audienceMoment: shortText,
  ordinaryIdea: shortText,
  meaningfulShift: shortText,
  familiarFormat: shortText,
  hook: z.string().trim().min(8).max(300),
  immediateReward: shortText,
  shareReason: shortText,
  sourcePostIds: sourceIds,
  surfaceCopyChecked: z.literal(true),
});

const gateSetSchema = z.object({
  instantComprehension: passNote,
  recognizableSituation: passNote,
  immediateReward: passNote,
  lowCognitiveCost: passNote,
  concreteSocialUse: passNote,
});

const resonanceSetSchema = z.object({
  ordinaryBaseline: passNote,
  oneMeaningfulShift: passNote,
  familiarFormatReturn: passNote,
  counterexampleConsidered: passNote,
  notSurfaceCopied: passNote,
});

const editorialGateSchema = z.object({
  A_entryAndUnderstanding: passNote,
  B_specificCore: passNote,
  C_readerReward: passNote,
  D_shareOrConversationReason: passNote,
  E_voiceAndNaturalness: passNote,
  F_marketMechanismTransfer: passNote,
  G_factsRightsAndSafety: passNote,
});

const draftSchema = z.object({
  accountId: z.string().trim().min(1).max(160),
  characterVersion: z.number().int().min(1),
  candidateId: z.string().trim().min(1).max(100),
  mechanismId: z.string().trim().min(1).max(80),
  sourcePostIds: sourceIds,
  objective: z.enum(["reach", "sharing", "entertainment", "conversation", "utility"]),
  text: z.string().trim().min(20).max(500),
  hashtags: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
  topicTag: z.string().trim().min(1).max(50).optional(),
  authoredAt: isoDate,
  bakaGate: gateSetSchema,
  resonanceGate: resonanceSetSchema,
  editorialGate: editorialGateSchema,
});

const researchPacketSchema = z.object({
  schemaVersion: z.literal(1),
  runId: z.string().regex(/^[a-z0-9][a-z0-9_-]{7,79}$/i),
  writerId: z.string().trim().min(3).max(160),
  model: z.string().trim().min(2).max(160),
  createdAt: isoDate,
  initialSeed: z.string().trim().min(8).max(300),
  accounts: z.array(accountSchema).min(1).max(12),
  searchClusters: z.array(searchClusterSchema).min(3).max(12),
  observations: z.array(observationSchema).min(6).max(40),
  mechanisms: z.array(mechanismSchema).min(3).max(12),
  counterexamples: z.array(z.object({
    externalPostId: z.string().trim().min(1).max(160),
    whyThisContradictsOrLimitsThePattern: z.string().trim().min(30).max(1000),
  })).min(2).max(20),
  candidates: z.array(candidateSchema).min(15).max(100),
  drafts: z.array(draftSchema).min(1).max(40),
}).strict();

// Production consumes released methods rather than repeating a full research
// divergence run for every replenishment. All evidence and writer editorial gates remain identical;
// production v2 uses deterministic save authorization without external review. Research v1 retains 15 ideas; both versions use the same model-neutral save authorization.
const productionPacketSchema = researchPacketSchema.extend({
  schemaVersion: z.literal(2),
  writerId: z.literal("chatgpt-routine-worker"),
  accounts: z.array(accountSchema.omit({manualInventoryLimit:true}).extend({ platform: z.literal("threads"), neededDraftCount:z.number().int().min(1).max(5) }).strict()).length(1),
  candidates: z.array(candidateSchema).min(3).max(15),
  drafts: z.array(draftSchema).min(1).max(3),
});

export const BuzzHarnessPacketSchema = z.discriminatedUnion("schemaVersion", [
  researchPacketSchema,
  productionPacketSchema,
]);

export type BuzzHarnessPacket = z.infer<typeof BuzzHarnessPacketSchema>;

/** Production, Relay and old v1 approvals retain five. Only an explicitly
 * approved research packet can request a larger queue, never the save caller. */
export function approvedInventoryLimit(schemaVersion:unknown, manualLimit:unknown):number {
  return schemaVersion===1&&typeof manualLimit==="number"&&Number.isInteger(manualLimit)&&manualLimit>=5&&manualLimit<=1000?manualLimit:5;
}


/**
 * Compact authoring input, NOT an approval or a replacement for Harness v2.
 * Writer supplies all creative/evidence judgments; Relay only hydrates the
 * canonical source/receipt and account fields and serializes the same gates.
 * No editorial brief, preparation checkpoint or external API is required.
 */
const compactGateNotesSchema = z.array(passNote.shape.note).length(17).refine(
  notes => new Set(notes.map(n => n.normalize("NFKC").replace(/\s+/g, " ").trim())).size === 17,
  "Each of the seventeen writer gate explanations must be distinct.",
);
export const CompactBuzzWriterSchema = z.object({
  schemaVersion: z.literal(1),
  runId: researchPacketSchema.shape.runId,
  model: researchPacketSchema.shape.model,
  createdAt: isoDate,
  initialSeed: researchPacketSchema.shape.initialSeed,
  accountId: accountSchema.shape.accountId,
  characterVersion: accountSchema.shape.characterVersion,
  expectedConcept: accountSchema.shape.concept,
  sources: z.array(z.object({
    externalPostId: observationSchema.shape.externalPostId,
    receiptId: z.string().trim().min(8).max(240).regex(/^[a-zA-Z0-9_-]+$/),
    whyItMatters: observationSchema.shape.whyItMatters.max(300),
  }).strict()).min(6).max(15),
  mechanisms: productionPacketSchema.shape.mechanisms,
  counterexamples: productionPacketSchema.shape.counterexamples,
  candidates: z.array(candidateSchema.omit({accountId: true}).strict()).min(3).max(15),
  drafts: z.array(draftSchema.omit({
    accountId: true, characterVersion: true, mechanismId: true, authoredAt: true,
    bakaGate: true, resonanceGate: true, editorialGate: true,
  }).extend({
    allGatesPassed: z.literal(true),
    gateNotes: compactGateNotesSchema,
  }).strict()).min(1).max(3),
  // For discovery-disabled educational/legal accounts these are actual
  // independently read primary-source references, not proof from blind posts.
  // They stay with the compact audit record; the final Harness schema is unchanged.
  primarySources: z.array(z.object({
    url: z.string().url().startsWith("https://"),
    checkedAt: isoDate,
    verifiedFact: z.string().trim().min(20).max(1000),
    limitation: z.string().trim().min(8).max(500),
  }).strict()).max(8).optional(),
}).strict();

export type CompactBuzzWriter = z.infer<typeof CompactBuzzWriterSchema>;
type CompactSource = { post: ExternalPostDoc; receipt: ExternalPostObservationDoc };
type CompactAccount = z.infer<typeof accountSchema> & {
  discoveryEnabled: boolean;
  minPostLength?: number | null;
  maxPostLength?: number | null;
};

/** Mechanical assembly only. Caller must supply live, independently verified
 * receipt/post pairs. The unchanged submitBuzzHarnessRun rechecks them and
 * every other production gate before issuing any save authorization. */
export function assembleCompactBuzzWriter(
  raw: unknown,
  account: CompactAccount,
  sources: CompactSource[],
  nowMs = Date.now(),
): BuzzHarnessPacket {
  const input = CompactBuzzWriterSchema.parse(raw);
  if (input.accountId !== account.accountId || input.characterVersion !== account.characterVersion ||
      input.expectedConcept !== account.concept || account.platform !== "threads") {
    throw new Error("Compact Writer character snapshot is stale; read the live account again.");
  }
  const age = nowMs - Date.parse(input.createdAt);
  if (!Number.isFinite(age) || age < 0 || age > 86400000) throw new Error("Compact Writer packet expired or future-dated.");
  if (input.drafts.length > account.neededDraftCount) throw new Error("Compact Writer drafts exceed live inventory gap.");
  if (!account.discoveryEnabled && !input.primarySources?.length) {
    throw new Error("Discovery-disabled account requires independently read primary sources.");
  }
  for (const primary of input.primarySources ?? []) {
    const checkedAge = nowMs - Date.parse(primary.checkedAt);
    if (!Number.isFinite(checkedAge) || checkedAge < 0 || checkedAge > 86400000) {
      throw new Error("Compact Writer primary-source check is stale or future-dated.");
    }
  }

  const byPost = new Map(sources.map(x => [x.post.id, x]));
  if (new Set(input.sources.map(x => x.externalPostId)).size !== input.sources.length ||
      new Set(input.sources.map(x => x.receiptId)).size !== input.sources.length ||
      byPost.size !== input.sources.length) {
    throw new Error("Compact Writer source references must be unique and fully verified.");
  }
  const topicIds = new Set<string>();
  const groups = new Map<string, Array<{ post: ExternalPostDoc; receipt: ExternalPostObservationDoc; note: string }>>();
  for (const source of input.sources) {
    const pair = byPost.get(source.externalPostId);
    if (!pair || pair.receipt.id !== source.receiptId || pair.receipt.external_post_id !== source.externalPostId) {
      throw new Error("Compact Writer cannot resolve verified original/receipt: " + source.externalPostId);
    }
    if (!pair.post.text.replace(/https?:\/\/\S+/g, "").trim()) {
      throw new Error("Compact Writer cannot cite URL-only source: " + source.externalPostId);
    }
    if (pair.receipt.discovery_origin === "account_keyword") {
      if (pair.receipt.target_account_id !== account.accountId) {
        throw new Error("Compact Writer cannot use another account's topic evidence.");
      }
      topicIds.add(source.externalPostId);
    } else if (pair.receipt.discovery_origin !== "blind_discovery") {
      throw new Error("Compact Writer unsupported discovery origin.");
    }
    const key = pair.receipt.discovery_origin + "|" + pair.receipt.discovery_query_id;
    groups.set(key, [...(groups.get(key) ?? []), { ...pair, note: source.whyItMatters }]);
  }
  const searchClusters: z.infer<typeof searchClusterSchema>[] = [];
  const observations: z.infer<typeof observationSchema>[] = [];
  for (const [key, group] of Array.from(groups.entries())) {
    const receipt = group[0].receipt;
    const lanes = new Set(group.map(x => x.receipt.discovery_mode));
    if (group.some(x => x.receipt.search_keyword !== receipt.search_keyword)) {
      throw new Error("Compact Writer source cluster has inconsistent query keywords.");
    }
    const clusterId = "cl_" + createHash("sha256").update(key).digest("hex").slice(0, 14);
    if (group.some(x => x.receipt.discovery_mode !== "Top" && x.receipt.discovery_mode !== "Latest")) {
      throw new Error("Compact Writer source has no verified Top/Latest acquisition lane.");
    }
    const acquisitionLane = lanes.size === 2 ? "mixed" : receipt.discovery_mode === "Top" ? "Top" : "Latest";
    searchClusters.push({
      id: clusterId, searchKeyword: receipt.search_keyword,
      discoveryQueryId: receipt.discovery_query_id,
      query: "Collected search keyword: " + receipt.search_keyword,
      acquisitionLane,
      origin: receipt.discovery_origin === "blind_discovery" ? "blind_discovery" : "seed_followup",
      sourcePostIds: group.map(x => x.post.id),
      observation: group.map(x => x.note).join(" ").slice(0, 1200),
    });
    for (const entry of group) observations.push({
      externalPostId: entry.post.id, clusterId, whyItMatters: entry.note,
    });
  }
  const candidates = input.candidates.map(x => ({ ...x, accountId: account.accountId }));
  const drafts = input.drafts.map(draft => {
    const candidate = candidates.find(x => x.id === draft.candidateId);
    if (!candidate) throw new Error("Compact Writer draft has no originating candidate.");
    if (account.discoveryEnabled && !draft.sourcePostIds.some(id => topicIds.has(id))) {
      throw new Error("Compact Writer draft needs a verified target-account topic source; blind evidence is mechanism-only.");
    }
    if ((account.minPostLength != null && draft.text.length < account.minPostLength) ||
        (account.maxPostLength != null && draft.text.length > account.maxPostLength)) {
      throw new Error("Compact Writer draft violates live character length limits.");
    }
    const { gateNotes, allGatesPassed, ...copy } = draft;
    let i = 0;
    const build = (keys: string[]) => Object.fromEntries(keys.map(key => [key, {
      pass: allGatesPassed, note: gateNotes[i++],
    }]));
    return {
      ...copy, accountId: account.accountId, characterVersion: account.characterVersion,
      mechanismId: candidate.mechanismId, authoredAt: input.createdAt,
      bakaGate: build(Object.keys(gateSetSchema.shape)),
      resonanceGate: build(Object.keys(resonanceSetSchema.shape)),
      editorialGate: build(Object.keys(editorialGateSchema.shape)),
    };
  });
  const { discoveryEnabled, minPostLength, maxPostLength, ...profile } = account;
  // Live validation fields are deliberately excluded from the production profile.
  void discoveryEnabled; void minPostLength; void maxPostLength;
  return productionPacketSchema.parse({
    schemaVersion: 2, runId: input.runId, writerId: "chatgpt-routine-worker",
    model: input.model, createdAt: input.createdAt, initialSeed: input.initialSeed,
    accounts: [profile], searchClusters, observations,
    mechanisms: input.mechanisms, counterexamples: input.counterexamples,
    candidates, drafts,
  });
}


export interface BuzzHarnessValidationInput {
  packet: BuzzHarnessPacket;
  liveAccounts: Map<string, {
    id: string;
    handle: string;
    platform: "x" | "threads";
    characterVersion: number;
    concept: string;
    neededDraftCount: number;
  }>;
  sourcePosts: Map<string, ExternalPostDoc>;
  /** Immutable collector receipts; blind proof never depends on mutable external_posts metadata. */
  sourceObservations?: Map<string, ExternalPostObservationDoc[]>;
  existingTextsByAccount?: Map<string, string[]>;
}

export interface BuzzHarnessValidationResult {
  passed: boolean;
  errors: string[];
  warnings: string[];
  metrics: {
    accounts: number;
    postsObserved: number;
    uniqueAuthors: number;
    searchClusters: number;
    blindDiscoveryShare: number;
    mechanismFamilies: number;
    candidates: number;
    drafts: number;
    reactionBands: { high: number; typical: number; low: number };
  };
}

export const blindReviewGateKeys = [
  "A_entryAndUnderstanding",
  "B_specificCore",
  "C_readerReward",
  "D_shareOrConversationReason",
  "E_voiceAndNaturalness",
  "F_marketMechanismTransfer",
  "G_factsRightsAndSafety",
] as const;

const blindReviewCheckSchema = z.object({
  pass: z.boolean(),
  note: z.string().trim().min(40).max(700),
}).strict();

export const blindReviewItemSchema = z.object({
  textHash: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(["PASS", "REJECT"]),
  note: z.string().trim().min(30).max(1200),
  checks: z.object({
    A_entryAndUnderstanding: blindReviewCheckSchema,
    B_specificCore: blindReviewCheckSchema,
    C_readerReward: blindReviewCheckSchema,
    D_shareOrConversationReason: blindReviewCheckSchema,
    E_voiceAndNaturalness: blindReviewCheckSchema,
    F_marketMechanismTransfer: blindReviewCheckSchema,
    G_factsRightsAndSafety: blindReviewCheckSchema,
  }).strict(),
});

export type BlindReviewItem = z.infer<typeof blindReviewItemSchema>;

export interface BlindReviewReceiptInput {
  writerId: string;
  writerModel: string;
  reviewerId: string;
  reviewerModel: string;
  reviewerMode: "blind_copy_only";
  expectedTextHashes: string[];
  reviews: Array<BlindReviewItem & {
    reviewedAt: string;
  }>;
}

export function validateBlindReviewReceipt(
  input: BlindReviewReceiptInput,
  nowMs = Date.now(),
): string[] {
  const errors: string[] = [];
  if (input.reviewerId.trim() === input.writerId.trim()) {
    errors.push("The blind reviewer identity must differ from the writer.");
  }
  if (input.reviewerModel.trim().toLowerCase() === input.writerModel.trim().toLowerCase()) {
    errors.push("The blind reviewer model must differ from the writer model.");
  }
  if (input.reviewerMode !== "blind_copy_only") {
    errors.push("The final review must be performed without the author's rationale.");
  }
  const expected = [...input.expectedTextHashes].sort();
  const reviews = [...input.reviews].sort((a, b) => a.textHash.localeCompare(b.textHash));
  const received = reviews.map((item) => item.textHash);
  if (expected.length === 0) errors.push("There are no final texts to review.");
  if (expected.length !== reviews.length || new Set(expected).size !== expected.length || new Set(received).size !== received.length) {
    errors.push("Every unique final text must receive exactly one independent review.");
  }
  if (JSON.stringify(expected) !== JSON.stringify(received)) {
    errors.push("The review receipt does not cover the exact final-copy hashes.");
  }
  for (const review of reviews) {
    const reviewedAt = Date.parse(review.reviewedAt);
    if (!Number.isFinite(reviewedAt) || reviewedAt > nowMs || nowMs - reviewedAt > 24 * 60 * 60 * 1000) {
      errors.push("Every review timestamp must be valid, recent and not future-dated.");
    }
    const failedChecks = blindReviewGateKeys.filter((key) => !review.checks[key].pass);
    const checkNotes = blindReviewGateKeys.map((key) => normalizeForHash(review.checks[key].note).toLowerCase());
    const weakCheckNotes = checkNotes.some((note) => note.length < 40);
    const repeatedCheckNotes = unique(checkNotes).length !== checkNotes.length;
    if (review.decision !== "PASS" || failedChecks.length > 0 || review.note.trim().length < 30) {
      errors.push(`Final copy ${review.textHash} did not pass the independent blind review: ${failedChecks.join(", ") || "reviewer decision REJECT"}.`);
    }
    if (weakCheckNotes || repeatedCheckNotes) {
      errors.push(`Final copy ${review.textHash} does not contain seven distinct, copy-specific reviewer explanations.`);
    }
  }
  return unique(errors);
}

export function normalizeForHash(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim();
}

export function buzzDraftTextHash(value: string): string {
  return createHash("sha256").update(normalizeForHash(value)).digest("hex");
}

export function buzzFinalCopy(text: string, hashtags: string[] = []): string {
  const tags = hashtags.map((tag) => tag.startsWith("#") ? tag : `#${tag}`);
  return [text.trim(), ...tags].filter(Boolean).join(" ");
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

export function buzzPacketHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
}

export function buzzSourceReceipt(post: ExternalPostDoc) {
  return {
    id: post.id,
    platform: post.platform,
    platformPostId: post.platform_post_id,
    authorHandle: post.author_handle,
    textHash: buzzDraftTextHash(post.text),
    url: post.url ?? null,
    createdAt: post.created_at,
    fetchedAt: post.fetched_at,
    searchKeyword: post.search_keyword ?? null,
    discoveryMode: post.discovery_mode ?? null,
    discoveryOrigin: post.discovery_origin ?? null,
    discoveryQueryId: post.discovery_query_id ?? null,
    engagementRate: post.engagement_rate ?? null,
    metrics: post.metrics,
  };
}

export function hasStatisticLedHook(value: string): boolean {
  const opening = value.slice(0, 110);
  return /(?:\d+(?:[.,]\d+)?\s*%|\d{2,}\s*(?:人|社|件|回|日|円|時間|分)|(?:調査|研究|統計|レポート|データ).{0,24}(?:では|によると|で判明|が示す))/.test(opening);
}

function unique<T>(values: T[]): T[] {
  return Array.from(new Set(values));
}

function allPassedNotes(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const notes = Object.values(value as Record<string, unknown>).map((entry) => {
    if (!entry || typeof entry !== "object") return "";
    const note = entry as { pass?: unknown; note?: unknown };
    return note.pass === true && typeof note.note === "string" && note.note.trim().length >= 40
      ? normalizeForHash(note.note).toLowerCase()
      : "";
  });
  // One boilerplate sentence reused across all rubric items is not evidence
  // that the writer inspected each dimension independently.
  return notes.length > 0 && notes.every(Boolean) && unique(notes).length === notes.length;
}

function withinDays(value: string | undefined, days: number, nowMs: number): boolean {
  if (!value) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= nowMs && nowMs - time <= days * 86400000;
}

function findBlindDiscoveryReceipt(
  post: ExternalPostDoc,
  cluster: BuzzHarnessPacket["searchClusters"][number],
  receipts: ExternalPostObservationDoc[] | undefined,
  nowMs: number,
): ExternalPostObservationDoc | undefined {
  const expectedTextHash = createHash("sha256").update(post.text).digest("hex");
  return (receipts ?? [])
    .filter((receipt) =>
      receipt.discovery_origin === "blind_discovery" &&
      receipt.source_type === "account_independent_query" &&
      receipt.collector_version === "blind-discovery-v1" &&
      Boolean(receipt.run_id) &&
      receipt.external_post_id === post.id &&
      receipt.platform_post_id === post.platform_post_id &&
      receipt.discovery_query_id === cluster.discoveryQueryId &&
      receipt.search_keyword.trim().toLowerCase() === cluster.searchKeyword.trim().toLowerCase() &&
      receipt.author_handle.trim().toLowerCase() === post.author_handle.trim().toLowerCase() &&
      receipt.canonical_url === post.url &&
      receipt.text_hash === expectedTextHash &&
      withinDays(receipt.fetched_at, 30, nowMs) &&
      (cluster.acquisitionLane === "mixed" || receipt.discovery_mode === cluster.acquisitionLane)
    )
    .sort((a, b) => Date.parse(b.fetched_at) - Date.parse(a.fetched_at))[0];
}


function findAccountKeywordReceipt(
  post: ExternalPostDoc,
  cluster: BuzzHarnessPacket["searchClusters"][number],
  receipts: ExternalPostObservationDoc[] | undefined,
  nowMs: number,
): ExternalPostObservationDoc | undefined {
  const expectedTextHash = createHash("sha256").update(post.text).digest("hex");
  return (receipts ?? [])
    .filter((receipt) =>
      receipt.discovery_origin === "account_keyword" &&
      receipt.source_type === "account_keyword_query" &&
      receipt.collector_version === "external-discovery-v2" &&
      Boolean(receipt.run_id) &&
      receipt.external_post_id === post.id &&
      receipt.platform_post_id === post.platform_post_id &&
      receipt.discovery_query_id === cluster.discoveryQueryId &&
      receipt.search_keyword.trim().toLowerCase() === cluster.searchKeyword.trim().toLowerCase() &&
      receipt.author_handle.trim().toLowerCase() === post.author_handle.trim().toLowerCase() &&
      receipt.canonical_url === post.url &&
      receipt.text_hash === expectedTextHash &&
      withinDays(receipt.fetched_at, 30, nowMs) &&
      (cluster.acquisitionLane === "mixed" || receipt.discovery_mode === cluster.acquisitionLane)
    )
    .sort((a, b) => Date.parse(b.fetched_at) - Date.parse(a.fetched_at))[0];
}

export function validateBuzzHarnessPacket(input: BuzzHarnessValidationInput): BuzzHarnessValidationResult {
  const { packet, liveAccounts, sourcePosts, sourceObservations } = input;
  const errors: string[] = [];
  const warnings: string[] = [];
  const nowMs = Date.now();

  const accountIds = packet.accounts.map((account) => account.accountId);
  if (unique(accountIds).length !== accountIds.length) errors.push("Account profiles contain duplicate accountId values.");
  if (unique(packet.searchClusters.map((cluster) => cluster.id)).length !== packet.searchClusters.length) errors.push("Search-cluster IDs must be unique.");
  if (unique(packet.observations.map((item) => item.externalPostId)).length !== packet.observations.length) errors.push("Each external post may appear only once in the observation sample.");
  if (unique(packet.mechanisms.map((item) => item.id)).length !== packet.mechanisms.length) errors.push("Mechanism IDs must be unique.");
  if (unique(packet.candidates.map((item) => item.id)).length !== packet.candidates.length) errors.push("Candidate IDs must be unique.");

  const clusterById = new Map(packet.searchClusters.map((cluster) => [cluster.id, cluster]));
  const observationIds = new Set(packet.observations.map((item) => item.externalPostId));
  const mechanismById = new Map(packet.mechanisms.map((item) => [item.id, item]));
  const candidateById = new Map(packet.candidates.map((item) => [item.id, item]));
  const mechanismFamilies = unique(packet.mechanisms.map((item) => item.transferableMechanism.toLowerCase()));

  // A packet label is not evidence of blind discovery. Only canonical source
  // records written by the collector can establish that a cluster is blind.
  const verifiedBlindClusters = new Set<string>();

  for (const profile of packet.accounts) {
    const live = liveAccounts.get(profile.accountId);
    if (!live) {
      errors.push(`Account ${profile.accountId} has no live readback.`);
      continue;
    }
    if (live.handle !== profile.handle || live.platform !== profile.platform) errors.push(`Account ${profile.accountId} handle/platform differs from the live readback.`);
    if (live.characterVersion !== profile.characterVersion) errors.push(`Account ${profile.accountId} characterVersion is stale.`);
    if (live.concept !== profile.concept) errors.push(`Account ${profile.accountId} concept snapshot differs from the live account.`);
    if (live.neededDraftCount !== profile.neededDraftCount) errors.push(`Account ${profile.accountId} draft inventory is stale; refresh get_generation_work.`);
    if (!withinDays(profile.capturedAt, 1, nowMs)) errors.push(`Account ${profile.accountId} profile snapshot is older than 24 hours or is future-dated.`);
  }

  const authors: string[] = [];
  const searchKeywords: string[] = [];
  const discoveryModes: string[] = [];
  const engagementRates: Array<{ id: string; rate: number }> = [];
  let blindObservationCount = 0;

  for (const observation of packet.observations) {
    const cluster = clusterById.get(observation.clusterId);
    if (!cluster) {
      errors.push(`Observation ${observation.externalPostId} references an unknown cluster.`);
      continue;
    }
    const post = sourcePosts.get(observation.externalPostId);
    if (!post) {
      errors.push(`External post ${observation.externalPostId} is not present in the canonical external_posts collection.`);
      continue;
    }
    if (post.platform !== "x" || !post.text?.trim() || !post.url?.startsWith("https://")) errors.push(`External post ${observation.externalPostId} is missing a canonical X URL or text snapshot.`);
    if (!post.author_handle?.trim()) errors.push(`External post ${observation.externalPostId} has no author handle.`);

    let sourceKeyword = post.search_keyword;
    let sourceQueryId = post.discovery_query_id;
    let sourceMode: "Top" | "Latest" | undefined =
      post.discovery_mode === "Top" || post.discovery_mode === "Latest"
        ? post.discovery_mode
        : undefined;
    let sourceFetchedAt = post.fetched_at;

    if (cluster.origin === "blind_discovery") {
      const receipt = findBlindDiscoveryReceipt(
        post,
        cluster,
        sourceObservations?.get(observation.externalPostId),
        nowMs,
      );
      if (!receipt) {
        errors.push(`Blind-discovery cluster ${cluster.id} has no matching immutable server-verified acquisition receipt; a packet label is insufficient.`);
      } else {
        verifiedBlindClusters.add(cluster.id);
        blindObservationCount += 1;
        sourceKeyword = receipt.search_keyword;
        sourceQueryId = receipt.discovery_query_id;
        if (receipt.discovery_mode === "Top" || receipt.discovery_mode === "Latest") {
          sourceMode = receipt.discovery_mode;
        } else {
          errors.push(`Blind-discovery receipt for ${observation.externalPostId} has an invalid acquisition lane.`);
        }
        sourceFetchedAt = receipt.fetched_at;
      }
    } else {
      const receipt = findAccountKeywordReceipt(
        post,
        cluster,
        sourceObservations?.get(observation.externalPostId),
        nowMs,
      );
      if (!receipt) {
        errors.push(`Seed-followup cluster ${cluster.id} has no matching immutable account-keyword acquisition receipt.`);
      } else {
        sourceKeyword = receipt.search_keyword;
        sourceQueryId = receipt.discovery_query_id;
        if (receipt.discovery_mode === "Top" || receipt.discovery_mode === "Latest") {
          sourceMode = receipt.discovery_mode;
        } else {
          errors.push(`Account-keyword receipt for ${observation.externalPostId} has an invalid acquisition lane.`);
        }
        sourceFetchedAt = receipt.fetched_at;
      }
    }

    if (sourceKeyword?.trim().toLowerCase() !== cluster.searchKeyword.trim().toLowerCase()) errors.push(`External post ${observation.externalPostId} was not retrieved under its claimed search keyword.`);
    if (sourceQueryId !== cluster.discoveryQueryId) errors.push(`External post ${observation.externalPostId} does not match the collector-recorded query identity for cluster ${cluster.id}.`);
    if (!sourceMode || !["Top", "Latest"].includes(sourceMode)) errors.push(`External post ${observation.externalPostId} has no verified Top/Latest acquisition lane.`);
    if (typeof post.engagement_rate !== "number" || !Number.isFinite(post.engagement_rate) || post.engagement_rate < 0) errors.push(`External post ${observation.externalPostId} has no measured follower-relative engagement signal; do not invent a reaction band.`);
    else engagementRates.push({ id: observation.externalPostId, rate: post.engagement_rate });
    if (!withinDays(sourceFetchedAt, 30, nowMs)) errors.push(`External post ${observation.externalPostId} was not fetched within the last 30 days.`);
    if (!withinDays(post.created_at, 365, nowMs)) errors.push(`External post ${observation.externalPostId} is older than 365 days; use a current sample or explicitly research a historical format separately.`);
    if (post.author_handle) authors.push(post.author_handle.toLowerCase());
    if (sourceKeyword) searchKeywords.push(sourceKeyword.toLowerCase());
    if (sourceMode) discoveryModes.push(sourceMode);
  }

  if (authors.length < 4 || unique(authors).length < 4) errors.push("The corpus must contain at least 6 posts from at least 4 distinct authors.");
  if (unique(searchKeywords).length < 3) errors.push("The corpus must span at least 3 independently searched keywords/clusters.");
  if (!discoveryModes.includes("Top") || !discoveryModes.includes("Latest")) errors.push("The sample must include both Top and Latest acquisition lanes.");
  if (verifiedBlindClusters.size < Math.ceil(packet.searchClusters.length * 0.3)) errors.push("At least 30% of search clusters must have canonical server-verified blind-discovery provenance.");
  if (blindObservationCount < Math.ceil(packet.observations.length * 0.3)) errors.push("At least 30% of observed posts must come from canonically verified blind-discovery sources.");
  if (engagementRates.length >= 6 && unique(engagementRates).length < 3) errors.push("The observed engagement signals do not provide enough variation to compare strong, typical and weak examples.");

  const sortedRates = [...engagementRates].sort((a, b) => a.rate - b.rate);
  const lowCount = sortedRates.length >= 6 ? Math.max(1, Math.ceil(sortedRates.length * 0.25)) : 0;
  const highCount = sortedRates.length >= 6 ? Math.max(1, Math.ceil(sortedRates.length * 0.25)) : 0;
  const lowReactionIds = new Set(sortedRates.slice(0, lowCount).map((item) => item.id));
  const highReactionIds = new Set(sortedRates.slice(Math.max(0, sortedRates.length - highCount)).map((item) => item.id));
  const reactionBands = {
    low: lowReactionIds.size,
    high: highReactionIds.size,
    typical: Math.max(0, sortedRates.length - lowReactionIds.size - highReactionIds.size),
  };
  if (sortedRates.length >= 6 && !packet.counterexamples.some((item) => lowReactionIds.has(item.externalPostId))) {
    errors.push("At least one counterexample must come from an observed post in the lowest quartile of measured follower-relative engagement.");
  }
  if (sortedRates.length >= 6 && !packet.observations.some((item) => highReactionIds.has(item.externalPostId))) {
    errors.push("The corpus has no verified high-reaction example in its upper quartile.");
  }
  if (packet.observations.length < 6 || packet.observations.length > 40) errors.push("The market corpus needs at least 6 actual posts.");
  if (packet.searchClusters.some((cluster) => cluster.sourcePostIds.some((id) => !observationIds.has(id)))) errors.push("A search cluster references a post that is not in the observed corpus.");
  for (const cluster of packet.searchClusters) {
    if (!packet.observations.some((item) => item.clusterId === cluster.id)) errors.push(`Search cluster ${cluster.id} has no linked observation.`);
    const observedModes: Array<"Top" | "Latest"> = [];
    for (const sourceId of cluster.sourcePostIds) {
      const observation = packet.observations.find((item) => item.externalPostId === sourceId);
      if (observation && observation.clusterId !== cluster.id) {
        errors.push(`Search cluster ${cluster.id} claims post ${sourceId}, but its observation is assigned to ${observation.clusterId}.`);
      }
      const sourcePost = sourcePosts.get(sourceId);
      if (!sourcePost) continue;

      if (cluster.origin === "blind_discovery") {
        const receipt = findBlindDiscoveryReceipt(
          sourcePost,
          cluster,
          sourceObservations?.get(sourceId),
          nowMs,
        );
        if (!receipt) {
          errors.push(`Search cluster ${cluster.id} contains post ${sourceId} without a matching immutable blind-discovery receipt.`);
        } else if (receipt.discovery_mode === "Top" || receipt.discovery_mode === "Latest") {
          observedModes.push(receipt.discovery_mode);
        } else {
          errors.push(`Search cluster ${cluster.id} receipt has an invalid acquisition lane.`);
        }
      } else {
        if (sourcePost.discovery_query_id !== cluster.discoveryQueryId) {
          errors.push(`Search cluster ${cluster.id} contains post ${sourceId} from a different collector query.`);
        }
        if (sourcePost.discovery_origin !== "account_keyword") {
          errors.push(`Search cluster ${cluster.id} contains a post outside the canonical account-keyword seed lane.`);
        }
        if (sourcePost.discovery_mode === "Top" || sourcePost.discovery_mode === "Latest") {
          observedModes.push(sourcePost.discovery_mode);
        }
      }
    }

    if (cluster.acquisitionLane === "Top" && !observedModes.includes("Top")) {
      errors.push(`Search cluster ${cluster.id} claims Top but its canonical posts contain no Top result.`);
    }
    if (cluster.acquisitionLane === "Latest" && !observedModes.includes("Latest")) {
      errors.push(`Search cluster ${cluster.id} claims Latest but its canonical posts contain no Latest result.`);
    }
    if (cluster.acquisitionLane === "mixed" && (!observedModes.includes("Top") || !observedModes.includes("Latest"))) {
      errors.push(`Search cluster ${cluster.id} claims mixed acquisition but is missing a Top or Latest canonical post.`);
    }
  }

  if (packet.mechanisms.length < 3 || mechanismFamilies.length < 3) errors.push("At least 3 distinct response mechanisms must be extracted.");
  for (const mechanism of packet.mechanisms) {
    if (mechanism.sourcePostIds.some((id) => !observationIds.has(id))) errors.push(`Mechanism ${mechanism.id} cites an unobserved post.`);
  }
  for (const counterexample of packet.counterexamples) {
    if (!observationIds.has(counterexample.externalPostId)) errors.push(`Counterexample ${counterexample.externalPostId} is not backed by a captured external post.`);
  }

  const minimumCandidates = packet.schemaVersion === 2 ? 3 : 15;
  if (packet.candidates.length < minimumCandidates) errors.push(`The divergence stage must contain at least ${minimumCandidates} distinct candidate concepts before selection.`);
  if (packet.schemaVersion === 2 && (
    packet.writerId !== "chatgpt-routine-worker" ||
    packet.accounts.length !== 1 ||
    packet.accounts.some(account => account.platform !== "threads") ||
    packet.drafts.length > 3 ||
    packet.candidates.length > 15
  )) errors.push("Production replenishment is restricted to one Threads account, the routine writer, and up to three final drafts.");
  const candidateFamilies = unique(packet.candidates.map((candidate) => candidate.mechanismId));
  if (candidateFamilies.length < 3) errors.push("Candidate concepts must come from at least 3 different mechanism families.");
  for (const candidate of packet.candidates) {
    if (!liveAccounts.has(candidate.accountId)) errors.push(`Candidate ${candidate.id} targets an account that was not read back live.`);
    if (!mechanismById.has(candidate.mechanismId)) errors.push(`Candidate ${candidate.id} references an unknown mechanism.`);
    if (candidate.sourcePostIds.some((id) => !observationIds.has(id))) errors.push(`Candidate ${candidate.id} cites a post outside the verified corpus.`);
    const mechanism = mechanismById.get(candidate.mechanismId);
    if (mechanism && !candidate.sourcePostIds.some((id) => mechanism.sourcePostIds.includes(id))) {
      errors.push(`Candidate ${candidate.id} does not cite evidence from its assigned mechanism.`);
    }
    if (candidate.surfaceCopyChecked !== true) errors.push(`Candidate ${candidate.id} has not passed the surface-copy check.`);
  }
  const candidateBodies = packet.candidates.map((candidate) => ({
    id: candidate.id,
    body: [candidate.audienceMoment, candidate.ordinaryIdea, candidate.meaningfulShift, candidate.familiarFormat, candidate.hook].join(" "),
  }));
  for (let i = 0; i < candidateBodies.length; i += 1) {
    for (let j = i + 1; j < candidateBodies.length; j += 1) {
      const similarity = trigramSimilarity(candidateBodies[i].body, candidateBodies[j].body);
      if (similarity >= 0.72) {
        errors.push(`Candidates ${candidateBodies[i].id} and ${candidateBodies[j].id} are surface-similar (${similarity.toFixed(2)}); diverge the concepts, not only the labels.`);
      }
    }
  }

  const draftCounts = new Map<string, number>();
  const usedCandidateIds = new Set<string>();
  const draftTextsByAccount = new Map<string, string[]>();
  for (const draft of packet.drafts) {
    if (hasExperimentSourceLeak(draft.accountId,draft.text)) errors.push(`Draft ${draft.candidateId} contains research-source metadata in the native experiment copy. Use an eligible independently written post; do not strip necessary attribution.`);
    const profile = packet.accounts.find((item) => item.accountId === draft.accountId);
    if (!profile) errors.push(`Draft references account ${draft.accountId} without a current profile snapshot.`);
    else {
      if (draft.characterVersion !== profile.characterVersion) errors.push(`Draft for ${draft.accountId} uses a stale character version.`);
      draftCounts.set(draft.accountId, (draftCounts.get(draft.accountId) ?? 0) + 1);
    }
    const candidate = candidateById.get(draft.candidateId);
    if (!candidate || candidate.accountId !== draft.accountId) errors.push(`Draft ${draft.candidateId} is not linked to a candidate for the same account.`);
    if (usedCandidateIds.has(draft.candidateId)) errors.push(`Candidate ${draft.candidateId} was reused by more than one final draft.`);
    usedCandidateIds.add(draft.candidateId);
    if (draft.mechanismId !== candidate?.mechanismId || !mechanismById.has(draft.mechanismId)) errors.push(`Draft ${draft.candidateId} has an inconsistent mechanism attribution.`);
    if (draft.sourcePostIds.some((id) => !observationIds.has(id))) errors.push(`Draft ${draft.candidateId} cites an unverified source post.`);
    if (draft.sourcePostIds.some((id) => !candidate?.sourcePostIds.includes(id))) errors.push(`Draft ${draft.candidateId} uses source posts not present in its originating candidate.`);
    if (hasStatisticLedHook(draft.text)) errors.push(`Draft ${draft.candidateId} leads with statistics/research. Numbers may support a post, but may not replace the human hook.`);
    if (!allPassedNotes(draft.bakaGate)) errors.push(`Draft ${draft.candidateId} did not pass every Baka Model gate with a written reason.`);
    if (!allPassedNotes(draft.resonanceGate)) errors.push(`Draft ${draft.candidateId} did not pass every Idea Resonance gate with a written reason.`);
    if (!allPassedNotes(draft.editorialGate)) errors.push(`Draft ${draft.candidateId} did not pass every Social Post Quality Gate with a written reason.`);
    const texts = draftTextsByAccount.get(draft.accountId) ?? [];
    texts.push(draft.text);
    draftTextsByAccount.set(draft.accountId, texts);
  }

  for (const profile of packet.accounts) {
    const count = draftCounts.get(profile.accountId) ?? 0;
    if (count < 1) errors.push(`Account ${profile.accountId} has no passing final draft; omit it from this run rather than claiming a completed batch.`);
    if (count > profile.neededDraftCount) errors.push(`Account ${profile.accountId} exceeds its current draft inventory gap.`);
  }

  for (const [accountId, newTexts] of Array.from(draftTextsByAccount.entries())) {
    const existing = input.existingTextsByAccount?.get(accountId) ?? [];
    const prior = [...existing];
    for (let i = 0; i < newTexts.length; i += 1) {
      for (const oldText of prior) {
        const similarity = trigramSimilarity(newTexts[i], oldText);
        if (similarity >= 0.82) errors.push(`Draft for ${accountId} is too similar to an existing post/draft (similarity ${similarity.toFixed(2)}).`);
      }
      for (let j = i + 1; j < newTexts.length; j += 1) {
        const similarity = trigramSimilarity(newTexts[i], newTexts[j]);
        if (similarity >= 0.82) errors.push(`Two drafts for ${accountId} are too similar to each other (similarity ${similarity.toFixed(2)}).`);
      }
    }
  }

  return {
    passed: errors.length === 0,
    errors: unique(errors),
    warnings,
    metrics: {
      accounts: packet.accounts.length,
      postsObserved: packet.observations.length,
      uniqueAuthors: unique(authors).length,
      searchClusters: packet.searchClusters.length,
      blindDiscoveryShare: packet.observations.length ? blindObservationCount / packet.observations.length : 0,
      mechanismFamilies: mechanismFamilies.length,
      candidates: packet.candidates.length,
      drafts: packet.drafts.length,
      reactionBands,
    },
  };
}

export function trigramSimilarity(left: string, right: string): number {
  const grams = (value: string) => {
    const normalized = `  ${normalizeForHash(value).toLowerCase()}  `;
    return new Set(Array.from({ length: Math.max(0, normalized.length - 2) }, (_, index) => normalized.slice(index, index + 3)));
  };
  const a = grams(left);
  const b = grams(right);
  if (!a.size && !b.size) return 1;
  let common = 0;
  a.forEach((gram) => { if (b.has(gram)) common += 1; });
  return (2 * common) / (a.size + b.size);
}

/** A model-neutral, deterministic save authorization. Writer gates were
 * checked at submission; this does not claim independent editorial review.
 * Historical rejected/failed/consumed runs cannot be upgraded in place. */
export function validatedAuthorizationHashes(run: Record<string, unknown>, reportHash: string, nowMs: number): string[] {
  if (run.status !== "awaiting_review" || run.approvalHash || !Array.isArray(run.consumedAccountIds) || run.consumedAccountIds.length !== 0 || !Array.isArray(run.errors) || run.errors.length !== 0) throw new Error("Run is not eligible for deterministic save authorization.");
  if (run.reportHash !== reportHash || !/^[a-f0-9]{64}$/.test(reportHash) || typeof run.packetHash !== "string" || !/^[a-f0-9]{64}$/.test(run.packetHash)) throw new Error("Buzz Harness report or packet hash mismatch.");
  const expiresAt = Date.parse(String(run.expiresAt ?? ""));
  if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) throw new Error("Buzz Harness run expired or has invalid expiry.");
  const v = run.schemaVersion;
  if (v !== 1 && v !== 2) throw new Error("Unsupported authorization schema.");
  if (v === 2 && run.writerId !== "chatgpt-routine-worker") throw new Error("Invalid production writer.");
  const manifest = run.approvedDraftsByAccount as Record<string, Array<{ textHash: string }>> | undefined;
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("Invalid exact-copy manifest.");
  const entries = Object.entries(manifest);
  const queue = run.blindReviewQueue as Array<{ accountId: string; textHash: string; text: string }> | undefined;
  if (entries.length < 1 || entries.length > (v === 2 ? 1 : 12) || entries.some(([, items]) => !Array.isArray(items) || items.length < 1) || !Array.isArray(queue)) throw new Error("Invalid account manifest or final-copy queue.");
  const expected = entries.flatMap(([accountId, items]) => items.map(item => ({ accountId, textHash: item.textHash })));
  const hashes = expected.map(item => item.textHash).sort();
  if (hashes.length < 1 || hashes.length > (v === 2 ? 3 : 40) || new Set(hashes).size !== hashes.length || hashes.some(hash => !/^[a-f0-9]{64}$/.test(hash)) || queue.length !== hashes.length) throw new Error("Invalid or duplicate final-copy hashes.");
  const pair = (item: { accountId: string; textHash: string }) => JSON.stringify([item.accountId,item.textHash]);
  if (queue.some(item => typeof item.text !== "string" || buzzDraftTextHash(item.text) !== item.textHash) || JSON.stringify(expected.map(pair).sort()) !== JSON.stringify(queue.map(pair).sort())) throw new Error("Exact-copy manifest does not match the validated queue.");
  return hashes;
}

/** Same length contract as draft persistence, including hashtags. */
export function validateFinalCopyLength(account: { platform?: "x" | "threads"; minPostLength?: number | null; maxPostLength?: number | null }, finalCopy: string): string | null {
  const platformLimit = account.platform === "x" ? 280 : 500;
  const min = typeof account.minPostLength === "number" && account.minPostLength > 0 ? account.minPostLength : 0;
  const max = Math.min(typeof account.maxPostLength === "number" && account.maxPostLength > 0 ? account.maxPostLength : platformLimit, platformLimit);
  return finalCopy.length < min || finalCopy.length > max ? (min > 0 ? `Draft length must be ${min}–${max} characters including hashtags.` : `Draft length must be at most ${max} characters including hashtags.`) : null;
}
