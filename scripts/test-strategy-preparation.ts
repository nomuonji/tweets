import assert from "node:assert/strict";
import { assertStrategyStage, strategyReviewGaps, EVIDENCE_KINDS, type StrategyPreparation, type EvidenceBasis, type EvidenceKind } from "../src/lib/strategy-preparation";

const basisByKind: Record<EvidenceKind,EvidenceBasis> = {own_baseline:"own_measurement",market_transaction:"paid_transaction",competitor_reach:"reach_measurement",competitor_monetization:"commercial_model_with_sales",counterevidence:"counterexample",offer_permission:"permission_record"};
const base: StrategyPreparation = {
  title: "Bounded editorial test", account_id: "account", baseline_character_version: 1,
  axis: "both", stage: "researching", problem: "Weak buyer intent", baseline: "72h cohorts n=20",
  market: "Reading instruction", audience: "Readers with specific decoding errors", persona: "Reading observer",
  content: "Short reading diagnostics", offer: "Verified textbook", purchase_mechanism: "Explicit need for practice",
  edge: "Verified source and worked example", economics: "Margin and target net proceeds",
  risk: "Identity dilution", alternatives: [{label:"Keep", comparison:"Existing role", is_control:true},{label:"Test",comparison:"Different topic sourcing",is_control:false}],
  evidence: EVIDENCE_KINDS.map(kind => ({kind, ref:"record:"+kind, observed_at:"2026-12-08", quality:"observed", verdict: kind==="counterevidence"?"contradicts":"supports", baseline_character_version:1, observation:"Specific observation", limitation:"Scope limited to sample", basis:basisByKind[kind], subject:kind==="competitor_reach"||kind==="competitor_monetization"?"same competitor":"subject:"+kind, source_checked_at:"2026-12-08", source_check:"Checked the relevant record and measurement scope"})),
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
const review = (evidence: StrategyPreparation["evidence"]) => assertStrategyStage({...base,stage:"review_requested",evidence});
assert.throws(()=>review(base.evidence.map(x=>x.kind==="market_transaction"?{...x,basis:"price_listing"}:x)),/market_transaction/);
assert.throws(()=>review(base.evidence.map(x=>x.kind==="competitor_reach"?{...x,basis:"platform_mechanism"}:x)),/competitor_reach/);
assert.throws(()=>review(base.evidence.map(x=>x.kind==="competitor_monetization"?{...x,basis:"price_listing"}:x)),/competitor_monetization/);
assert.throws(()=>review(base.evidence.map(x=>x.kind==="competitor_monetization"?{...x,subject:"unrelated competitor"}:x)),/同一競合/);
assert.throws(()=>review(base.evidence.map(x=>x.kind==="counterevidence"?{...x,verdict:"supports"}:x)),/counterevidence/);
assert.throws(()=>review(base.evidence.map(x=>x.kind==="market_transaction"?{...x,source_checked_at:undefined}:x)),/market_transaction/);
assert.throws(()=>review(base.evidence.map(x=>x.kind==="market_transaction"?{...x,source_checked_at:"2026-12-07"}:x)),/market_transaction/);
const denied = {...base.evidence.find(x=>x.kind==="offer_permission")!,verdict:"contradicts" as const};
assert.throws(()=>review([...base.evidence,denied]),/掲載許可/);
assert.doesNotThrow(()=>review([...base.evidence,{...denied,observed_at:"2026-12-07",source_checked_at:"2026-12-07"}]));
assert.throws(()=>review([...base.evidence,{...denied,subject:"different placement",observed_at:"2026-12-07",source_checked_at:"2026-12-07"}]),/掲載許可/);
assert.throws(()=>review(base.evidence.map(x=>({...x,basis:undefined}))),/証拠/);
console.log("Strategy preparation: 26 assertions passed");

import { auditStrategyPriority, assertStrategyPriority, type PriorityEntry } from "../src/lib/strategy-priority";
const records = [{id:"a",revision:2,stage:"researching",axis:"reach"},{id:"b",revision:3,stage:"hold",axis:"both"}];
const entry = (r: typeof records[number], rank: number): PriorityEntry => ({rank,id:r.id,recordRevision:r.revision,stage:r.stage,axis:r.axis,priority:"high",why:"reason",next:"next",revenue:"unknown",evidence:"evidence",cost:"low",condition:"condition"});
const ranking=records.map((r,i)=>entry(r,i+1));
assert.equal(auditStrategyPriority(ranking,records).current,true);
assert.equal(auditStrategyPriority([...ranking].reverse(),records).current,true);
assert.equal(auditStrategyPriority([ranking[0]],records).unranked[0].id,"b");
assert.throws(()=>assertStrategyPriority([ranking[0]],records),/未評価/);
assert.throws(()=>assertStrategyPriority([ranking[0],{...ranking[0],rank:2}],records),/重複/);
assert.throws(()=>assertStrategyPriority([ranking[0],{...ranking[1],rank:3}],records),/連番/);
assert.throws(()=>assertStrategyPriority([ranking[0],{...ranking[1],recordRevision:2}],records),/stale/);
assert.throws(()=>assertStrategyPriority(ranking,[...records,{id:"c",revision:1,stage:"researching",axis:"reach"}]),/未評価/);
assert.throws(()=>assertStrategyPriority(ranking,[records[0]]),/missing/);
assert.throws(()=>assertStrategyPriority([ranking[0],{...ranking[1],why:""}],records),/形式/);
assert.throws(()=>assertStrategyPriority([ranking[0],{...ranking[1],stage:"researching"}],records),/stale/);
assert.throws(()=>assertStrategyPriority(undefined,[]),/形式/);
assert.equal(auditStrategyPriority([],[]).current,true);
console.log("Priority integrity: 13 assertions passed");
