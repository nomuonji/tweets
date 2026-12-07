import assert from "node:assert/strict";
import { assertStrategyStage, strategyReviewGaps, EVIDENCE_KINDS, type StrategyPreparation } from "../src/lib/strategy-preparation";

const base: StrategyPreparation = {
  title: "Bounded editorial test", account_id: "account", baseline_character_version: 1,
  axis: "both", stage: "researching", problem: "Weak buyer intent", baseline: "72h cohorts n=20",
  market: "Reading instruction", audience: "Readers with specific decoding errors", persona: "Reading observer",
  content: "Short reading diagnostics", offer: "Verified textbook", purchase_mechanism: "Explicit need for practice",
  edge: "Verified source and worked example", economics: "Margin and target net proceeds",
  risk: "Identity dilution", alternatives: [{label:"Keep", comparison:"Existing role", is_control:true},{label:"Test",comparison:"Different topic sourcing",is_control:false}],
  evidence: EVIDENCE_KINDS.map(kind => ({kind, ref:"record:"+kind, observed_at:"2026-12-08", quality:"observed", verdict: kind==="counterevidence"?"contradicts":"supports", baseline_character_version:1, observation:"Specific observation", limitation:"Scope limited to sample"})),
  open_questions: [], next_research: "Review data",
  test: {change:"One content variable",metric:"Matched 72h and attributed CV",sample:"20 each",success:"Median +20%, CV tracked",failure:"No improvement",rollback:"Restore former editorial mix"},
  decision_reason:"Evidence supports limited trial, not deployment",
};
assert.deepEqual(strategyReviewGaps(base), []);
assert.doesNotThrow(() => assertStrategyStage({...base,stage:"review_requested"}));
const missing = {...base, stage:"review_requested" as const, evidence:[]};
assert.throws(() => assertStrategyStage(missing), /Preparation incomplete/);
assert.doesNotThrow(() => assertStrategyStage({...missing,stage:"researching"}));
assert.throws(() => assertStrategyStage({...base,stage:"review_requested",open_questions:["Buyer behavior unknown"]}), /未解決/);
assert.throws(() => assertStrategyStage({...base,stage:"review_requested",alternatives:base.alternatives.filter(x=>!x.is_control)}), /現行維持/);
assert.throws(() => assertStrategyStage({...base,stage:"review_requested",evidence:base.evidence.map(x=>x.kind==="market_transaction"?{...x,quality:"inferred"}:x)}), /market_transaction/);
assert.throws(() => assertStrategyStage({...base,stage:"review_requested",evidence:base.evidence.map(x=>x.kind==="offer_permission"?{...x,quality:"reported"}:x)}), /offer_permission/);
assert.throws(() => assertStrategyStage({...base,stage:"review_requested",economics:"未確認"}), /採算/);
assert.throws(() => assertStrategyStage({...base,stage:"hold",decision_reason:""}), /reason/);
assert.throws(() => assertStrategyStage({...base,stage:"active" as never}), /Invalid/);
assert.doesNotThrow(() => assertStrategyStage({...base,axis:"reach",stage:"review_requested",offer:"",purchase_mechanism:"",economics:"",evidence:base.evidence.filter(x=>["own_baseline","competitor_reach","counterevidence"].includes(x.kind))}));
assert.throws(() => assertStrategyStage({...base,stage:"review_requested",evidence:base.evidence.map(x=>x.kind==="offer_permission"?{...x,verdict:"contradicts"}:x)}), /offer_permission/);
assert.throws(() => assertStrategyStage({...base,stage:"review_requested",evidence:base.evidence.map(x=>x.kind==="market_transaction"?{...x,verdict:"inconclusive"}:x)}), /market_transaction/);
assert.throws(() => assertStrategyStage({...base,stage:"review_requested",baseline_character_version:2}), /own_baseline/);
console.log("Strategy preparation: 15 assertions passed");
