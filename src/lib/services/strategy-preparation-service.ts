import { audienceContext } from "@/lib/audience-context";
import { z } from "zod";
import { adminDb } from "@/lib/firebase/admin";
import { getCharacterVersion } from "@/lib/character-version";
import { STRATEGY_PRIORITY_KEY, auditStrategyPriority, type PriorityRecord } from "@/lib/strategy-priority";
import { getProjectContext } from "@/lib/services/project-context-service";
import {
  STRATEGY_POOL_COLLECTION, STRATEGY_STAGES, EVIDENCE_KINDS, EVIDENCE_BASES,
  strategyReviewGaps, assertStrategyStage, type StrategyRecord,
} from "@/lib/strategy-preparation";

const line = z.string().trim().max(5000);
const required = line.min(1);
export const strategyId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
// Existing account document IDs may contain dots (e.g. threads_jellyfish.1619959).
export const strategyAccountId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,255}$/);
export const strategyInput = z.object({
  title: required.max(300), account_id: strategyAccountId,
  baseline_character_version: z.number().int().min(1),
  axis: z.enum(["reach", "conversion", "both"]),
  stage: z.enum(STRATEGY_STAGES),
  problem: required, baseline: line, market: line, audience: line, persona: line, content: line,
  offer: line, purchase_mechanism: line, edge: line, economics: line, risk: line,
  alternatives: z.array(z.object({ label: required.max(300), comparison: line, is_control: z.boolean() }).strict()).max(15),
  evidence: z.array(z.object({
    kind: z.enum(EVIDENCE_KINDS), ref: required.max(1500),
    observed_at: z.string().refine(v => Number.isFinite(Date.parse(v)), "Invalid evidence date"),
    quality: z.enum(["observed", "reported", "inferred", "unknown"]),
    observation: required, limitation: required,
    verdict: z.enum(["supports", "contradicts", "inconclusive"]),
    baseline_character_version: z.number().int().min(1).optional(),
    basis: z.enum(EVIDENCE_BASES).optional(),
    subject: required.max(500).optional(),
    source_checked_at: z.string().refine(v => Number.isFinite(Date.parse(v)), "Invalid source check date").optional(),
    source_check: required.optional(),
  }).strict()).max(80),
  open_questions: z.array(required).max(50), next_research: required,
  test: z.object({ change: line, metric: line, sample: line, success: line, failure: line, rollback: line }).strict(),
  decision_reason: line,
}).strict();

const pool = () => adminDb.collection(STRATEGY_POOL_COLLECTION);
const decorate = (record: StrategyRecord) => ({
  ...record, audienceContext: audienceContext(record.account_id, record.baseline_character_version), review_gaps: strategyReviewGaps(record),
  deployment_authorized: false as const,
});
export async function getStrategyPreparation(id: string) {
  const snap = await pool().doc(strategyId.parse(id)).get();
  if (!snap.exists) throw new Error("Preparation not found");
  return decorate({ ...snap.data(), id: snap.id } as StrategyRecord);
}
export async function listStrategyPreparations({ limit = 50, cursor }: { limit?: number; cursor?: string } = {}) {
  let query = pool().orderBy("updated_at", "desc").orderBy("__name__", "desc");
  if (cursor) {
    const snap = await pool().doc(strategyId.parse(cursor)).get();
    if (!snap.exists) throw new Error("Preparation cursor no longer exists");
    query = query.startAfter(snap);
  }
  const snap = await query.limit(limit + 1).get();
  const docs = snap.docs.slice(0, limit);
  return {
    items: docs.map(doc => decorate({ ...doc.data(), id: doc.id } as StrategyRecord)),
    nextCursor: snap.docs.length > limit ? docs[docs.length - 1].id : null,
  };
}
/** Read all candidate identifiers and revisions, not full evidence bodies. */
export async function getStrategyPriorityAudit() {
  const [contextResult, records] = await Promise.all([
    getProjectContext(STRATEGY_PRIORITY_KEY),
    pool().select("title","revision","stage","axis").get(),
  ]);
  const context = contextResult.context;
  const audit = auditStrategyPriority(context?.metadata?.ranking,records.docs.map(doc=>({...doc.data(),id:doc.id}) as PriorityRecord));
  return {...audit, contextRevision:context?.revision??null, updatedAt:context?.updated_at??null, active:context?.status==="active", deployment_authorized:false as const};
}
/** Only writes preparation records and their history. No account/offer/scheduler mutation. */
export async function saveStrategyPreparation(id: string, expectedRevision: number, input: unknown) {
  const parsed = strategyInput.parse(input);
  assertStrategyStage(parsed);
  const ref = pool().doc(strategyId.parse(id));
  const accountRef = adminDb.collection("accounts").doc(parsed.account_id);
  return adminDb.runTransaction(async tx => {
    const previous = await tx.get(ref);
    const account = await tx.get(accountRef);
    if (!account.exists) throw new Error("Account not found");
    const old = previous.data() as StrategyRecord | undefined;
    const current = old?.revision ?? 0;
    if (current !== expectedRevision) throw new Error("Preparation revision conflict; refresh and retry");
    if (old && old.account_id !== parsed.account_id) throw new Error("Cannot move preparation to another account");
    if (parsed.stage === "review_requested" &&
        getCharacterVersion(account.data() as Parameters<typeof getCharacterVersion>[0]) !== parsed.baseline_character_version) {
      throw new Error("Live character version changed; re-research the baseline before review");
    }
    const now = new Date().toISOString();
    const next: StrategyRecord = { ...parsed, id, revision: current + 1, created_at: old?.created_at ?? now, updated_at: now };
    if (old) tx.set(ref.collection("revisions").doc(String(current)), old);
    tx.set(ref, next);
    return decorate(next);
  });
}
