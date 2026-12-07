/**
 * Preparation only: structural review eligibility is not a winning strategy
 * or permission to change an account, publish, or activate an offer.
 */
export const STRATEGY_POOL_COLLECTION = "strategy_preparation";
export const STRATEGY_STAGES = ["researching", "hold", "review_requested", "rejected"] as const;
export const EVIDENCE_KINDS = ["own_baseline", "market_transaction", "competitor_reach", "competitor_monetization", "counterevidence", "offer_permission"] as const;
export type StrategyStage = typeof STRATEGY_STAGES[number];
export type EvidenceKind = typeof EVIDENCE_KINDS[number];
export type StrategyEvidence = {
  kind: EvidenceKind;
  ref: string;
  observed_at: string;
  quality: "observed" | "reported" | "inferred" | "unknown";
  observation: string;
  limitation: string;
  verdict: "supports" | "contradicts" | "inconclusive";
  baseline_character_version?: number;
};
export type StrategyPreparation = {
  title: string;
  account_id: string;
  baseline_character_version: number;
  axis: "reach" | "conversion" | "both";
  stage: StrategyStage;
  problem: string;
  baseline: string;
  market: string;
  audience: string;
  persona: string;
  content: string;
  offer: string;
  purchase_mechanism: string;
  edge: string;
  economics: string;
  risk: string;
  alternatives: { label: string; comparison: string; is_control: boolean }[];
  evidence: StrategyEvidence[];
  open_questions: string[];
  next_research: string;
  test: { change: string; metric: string; sample: string; success: string; failure: string; rollback: string };
  decision_reason: string;
};
export type StrategyRecord = StrategyPreparation & {
  id: string; revision: number; created_at: string; updated_at: string;
};

const meaningful = (value: string) =>
  typeof value === "string" && value.trim().length > 0 &&
  !/^(?:unknown|n\/a|tbd|未確認|未定|不明|未調査|なし|—|-)$/i.test(value.trim());

export function strategyReviewGaps(record: StrategyPreparation): string[] {
  const gaps: string[] = [];
  const required: [string, string][] = [
    ["現状・問題", record.problem], ["現行基準", record.baseline],
    ["市場", record.market], ["読者", record.audience], ["人格", record.persona],
    ["投稿内容", record.content], ["競争優位", record.edge], ["リスク", record.risk],
    ["実験変更", record.test.change], ["指標", record.test.metric],
    ["必要標本", record.test.sample], ["成功条件", record.test.success],
    ["失敗条件", record.test.failure], ["撤退条件", record.test.rollback],
    ["判断根拠", record.decision_reason],
  ];
  if (record.axis !== "reach") required.push(
    ["商材", record.offer], ["購買機序", record.purchase_mechanism], ["採算", record.economics],
  );
  for (const [label, value] of required) if (!meaningful(value)) gaps.push(label);
  if (!record.alternatives.some(a => a.is_control && meaningful(a.comparison))) gaps.push("現行維持の対照案");
  if (!record.alternatives.some(a => !a.is_control && meaningful(a.comparison))) gaps.push("比較する代替案");
  const kinds: EvidenceKind[] = ["own_baseline", "competitor_reach", "counterevidence"];
  if (record.axis !== "reach") kinds.push("market_transaction", "competitor_monetization", "offer_permission");
  for (const kind of kinds) {
    const accepted = record.evidence.some(e =>
      e.kind === kind && (e.quality === "observed" || (kind !== "own_baseline" && kind !== "offer_permission" && e.quality === "reported")) &&
      (kind === "counterevidence" ? e.verdict !== "inconclusive" && (e.verdict === "supports" || e.verdict === "contradicts") : e.verdict === "supports") &&
      (kind !== "own_baseline" || e.baseline_character_version === record.baseline_character_version) &&
      meaningful(e.ref) && meaningful(e.observation) && meaningful(e.limitation) &&
      Number.isFinite(Date.parse(e.observed_at)),
    );
    if (!accepted) gaps.push("証拠: " + kind);
  }
  if (record.open_questions.length) gaps.push("未解決の研究課題");
  return gaps;
}

/** Reject unsupported promotions into review. Review never means deployment. */
export function assertStrategyStage(record: StrategyPreparation) {
  if (!STRATEGY_STAGES.includes(record.stage)) throw new Error("Invalid strategy stage");
  if (record.stage === "review_requested") {
    const gaps = strategyReviewGaps(record);
    if (gaps.length) throw new Error("Preparation incomplete: " + gaps.join(", "));
  }
  if ((record.stage === "hold" || record.stage === "rejected") && !meaningful(record.decision_reason)) {
    throw new Error("Hold/reject reason required");
  }
}
