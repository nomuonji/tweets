/** Tactical studies are append-only research, never publication authorization. */
import type {ReactionCounter} from "@/lib/types";
import {isPerformanceSnapshotDue} from "@/lib/performance-snapshots";
export type TacticalArm = "control" | "variant";
export type TacticalLabel = {post_id:string; arm:TacticalArm};
export type TacticalPost = {
  id:string; account_id:string; character_version?:number; created_at:string; text:string;
  performance_snapshots?:{"72h"?:{age_hours:number;captured_at?:string;capture_source?:"threads_insights";metrics:{impressions:number|null;likes?:number|null;replies?:number|null;reposts_or_rethreads?:number|null;quotes?:number|null;reaction_counters_missing?:ReactionCounter[]}}};
};
export type TacticalObservation = {post_id:string;arm:TacticalArm;created_at:string;captured_at:string|null;age_hours:number;impressions:number;reactions?:number|null};
// Older snapshots can contain compatibility zeros without coverage metadata.
// Only count reactions when every counter was explicitly observed.
export function observedReactions(m: {likes?:number|null;replies?:number|null;reposts_or_rethreads?:number|null;quotes?:number|null;reaction_counters_missing?:ReactionCounter[]}):number|null {
  if(!Array.isArray(m.reaction_counters_missing)||m.reaction_counters_missing.length)return null;
  const values=[m.likes,m.replies,m.reposts_or_rethreads,m.quotes];
  if(!values.every(v=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0))return null;
  return (values as number[]).reduce((a,b)=>a+b,0);
}
/** Historical list snapshots may have `missing: []` with placeholder zeros.
 * The source marker is required even when the counters claim full coverage. */
export function observedSnapshotReactions(snapshot: {
  capture_source?: "threads_insights";
  metrics: Parameters<typeof observedReactions>[0];
} | undefined): number | null {
  return snapshot?.capture_source === "threads_insights" ? observedReactions(snapshot.metrics) : null;
}
export const eligibleTacticalPosts = (posts:TacticalPost[],account:string,version:number) => posts.filter(p=>{
  const s=p.performance_snapshots?.["72h"];
  return p.account_id===account&&p.character_version===version&&Number.isFinite(Date.parse(p.created_at))&&
    !!s&&typeof s.captured_at==="string"&&isPerformanceSnapshotDue(p.created_at,new Date(s.captured_at),"72h")&&typeof s.metrics.impressions==="number"&&Number.isFinite(s.metrics.impressions)&&s.metrics.impressions>=0;
});
export function bindTacticalObservations(posts:TacticalPost[],account:string,version:number,labels:TacticalLabel[]):TacticalObservation[]{
  const eligible=eligibleTacticalPosts(posts,account,version);
  const ids=new Set(eligible.map(p=>p.id));
  if(ids.size!==eligible.length)throw Error("Duplicate source post");
  const by=new Map(labels.map(l=>[l.post_id,l.arm]));
  if(by.size!==labels.length||by.size!==ids.size||labels.some(l=>!ids.has(l.post_id)||!["control","variant"].includes(l.arm)))throw Error("Classify every eligible post exactly once; no cherry-picking or foreign posts");
  return eligible.map(p=>{
    const s=p.performance_snapshots!["72h"]!;
    return {post_id:p.id,arm:by.get(p.id)!,created_at:p.created_at,captured_at:s.captured_at??null,age_hours:(Date.parse(s.captured_at!)-Date.parse(p.created_at))/3_600_000,impressions:s.metrics.impressions!,reactions:observedSnapshotReactions(s)};
  }).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||a.post_id.localeCompare(b.post_id));
}
function armSummary(rows:TacticalObservation[],threshold:number) {
  const x=rows.map(r=>r.impressions).sort((a,b)=>a-b);
  const n=x.length;
  const measured=rows.filter(r=>typeof r.reactions==="number"&&Number.isFinite(r.reactions)&&r.reactions>=0);
  const zeroReactions=measured.filter(r=>r.reactions===0).length;
  const exposed=measured.filter(r=>r.impressions>=threshold);
  const exposure=measured.reduce((sum,r)=>sum+r.impressions,0);
  const reactionSum=measured.reduce((sum,r)=>sum+r.reactions!,0);
  return {n,median:n?(x[Math.floor((n-1)/2)]+x[Math.floor(n/2)])/2:null,atOrAbove:x.filter(v=>v>=threshold).length,zeros:x.filter(v=>v===0).length,min:n?x[0]:null,max:n?x[n-1]:null,
    reactionMeasured:measured.length,reactionUnknown:n-measured.length,zeroReactions,zeroReactionRate:measured.length?zeroReactions/measured.length:null,
    exposedMeasured:exposed.length,exposedZeroReactions:exposed.filter(r=>r.reactions===0).length,exposedZeroReactionRate:exposed.length?exposed.filter(r=>r.reactions===0).length/exposed.length:null,
    reactionSum,reactionsPerImpression:exposure>0?reactionSum/exposure:null};
}
function compare(rows:TacticalObservation[],threshold:number,minPerArm:number) {
  const control=armSummary(rows.filter(r=>r.arm==="control"),threshold);
  const variant=armSummary(rows.filter(r=>r.arm==="variant"),threshold);
  const adequate=control.n>=minPerArm&&variant.n>=minPerArm;
  const ratio=control.median!==null&&control.median>0&&variant.median!==null?variant.median/control.median:null;
  return {control,variant,ratio,adequate,direction:!adequate||control.median===null||variant.median===null?"insufficient":variant.median>control.median?"variant_higher":variant.median<control.median?"control_higher":"tie"} as const;
}
export function summarizeTacticalObservations(rows:TacticalObservation[],threshold=100,minPerArm=5){
  const sorted=[...rows].sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||a.post_id.localeCompare(b.post_id));
  const mid=Math.floor(sorted.length/2);
  const overall=compare(sorted,threshold,minPerArm);
  const early=compare(sorted.slice(0,mid),threshold,minPerArm);
  const late=compare(sorted.slice(mid),threshold,minPerArm);
  const temporal=early.direction==="insufficient"||late.direction==="insufficient"?"insufficient":early.direction!==late.direction?"inconsistent":early.direction==="tie"?"tie":"same_direction";
  return {overall,early,late,temporal,threshold,minPerArm,causal_effect_verified:false as const,deployment_authorized:false as const};
}
export type TacticalStudyInput={
  mode:"retrospective"|"offline_plan"; title:string; hypothesis:string; factor:string;
  control:string; variant:string; classification_rule:string; metric:"fixed_72h_impressions"; threshold:number; min_per_arm:number;
  audience:string; mechanism:string; success:string; falsifier:string; limitations:string; next_step:string;
  source_refs:string[]; examples:{arm:TacticalArm;text:string;assessment:string}[];
  labels:TacticalLabel[];
};
export type TacticalStudyRecord=TacticalStudyInput & {
  id:string;strategy_id:string;strategy_revision:number;account_id:string;character_version:number;
  created_at:string;source_scope:string;observations:TacticalObservation[];
};

/** Read-only tracking for prospective experiments. Use the exact batch/arm
 * metadata preserved on the published post, never classify by its wording. */
export type TrackedExperimentPost = TacticalPost & {
  source_draft_id?:string;
  draft_provenance?:{batchId?:string;candidateId?:string;structure?:string};
};
// Capture state is independent of experiment attribution. A closed fixed-age
// window cannot be recovered by a later lifetime metric.
function captureState72(createdAt:string,measured:boolean,now:Date){
  if(measured)return "captured" as const;
  const age=(now.getTime()-Date.parse(createdAt))/3_600_000;
  if(!Number.isFinite(age)||age<0)return "invalid_timestamp" as const;
  return age<72?"not_due" as const:age<78?"due" as const:"missed" as const;
}
function captureCounts72(rows:Array<{capture_state:string}>){
  return {captured:rows.filter(r=>r.capture_state==="captured").length,
    not_due:rows.filter(r=>r.capture_state==="not_due").length,
    due:rows.filter(r=>r.capture_state==="due").length,
    missed:rows.filter(r=>r.capture_state==="missed").length,
    invalid_timestamp:rows.filter(r=>r.capture_state==="invalid_timestamp").length};
}
export function summarizeTrackedExperiment(posts:TrackedExperimentPost[],accountId:string,version:number,batchId:string,threshold=100,now=new Date()){
  const matching=posts.filter(p=>p.account_id===accountId&&p.character_version===version&&p.draft_provenance?.batchId===batchId);
  const candidateCounts=new Map<string,number>();
  for(const p of matching){const id=p.draft_provenance?.candidateId;if(id)candidateCounts.set(id,(candidateCounts.get(id)??0)+1);}
  const eligibleIds=new Set(eligibleTacticalPosts(matching,accountId,version).map(p=>p.id));
  const rows=matching.map(p=>{
    const meta=p.draft_provenance!,snapshot=p.performance_snapshots?.["72h"];
    const candidateId=meta.candidateId??null,arm=meta.structure??null;
    const measured=eligibleIds.has(p.id);
    const capture_state=captureState72(p.created_at,measured,now);
    const ageHours=typeof snapshot?.captured_at==="string"?(Date.parse(snapshot.captured_at)-Date.parse(p.created_at))/3_600_000:NaN;
    return {post_id:p.id,source_draft_id:p.source_draft_id??null,candidate_id:candidateId,arm,created_at:p.created_at,capture_state,
      age_hours:Number.isFinite(ageHours)?ageHours:null,impressions:measured?snapshot!.metrics.impressions:null,
      reactions:measured?observedSnapshotReactions(snapshot):null,
      status:!candidateId||!arm||!p.source_draft_id?"attribution_missing":candidateCounts.get(candidateId)!>1?"duplicate_candidate":measured?"measured":snapshot?"outside_window_or_missing_exposure":capture_state==="missed"?"missed_snapshot":"awaiting_snapshot"};
  });
  const arms=Array.from(new Set(rows.map(r=>r.arm).filter((a):a is string=>!!a))).sort().map(arm=>{
    const group=rows.filter(r=>r.arm===arm);
    const measured=group.filter(r=>r.status==="measured").map(r=>({post_id:r.post_id,arm:"variant" as const,created_at:r.created_at,captured_at:null,age_hours:r.age_hours!,impressions:r.impressions!,reactions:r.reactions}));
    return {arm,published:group.length,unmeasured:group.length-measured.length,captureCounts:captureCounts72(group),...armSummary(measured,threshold)};
  });
  return {batchId,accountId,characterVersion:version,threshold,published:rows.length,arms,rows,captureCounts:captureCounts72(rows),
    causal_effect_verified:false as const,deployment_authorized:false as const};
}

/** A lightweight packet ID includes its JST creation day. A post from this
 * packet cannot have been published before that day. Restrict only an exact
 * account-bound Writer ID, never older/unrelated experiment IDs. */
export function lightweightTrackingStart(batchId:string,accountId:string):string|null {
  const m=/^lw-(\d{4})(\d{2})(\d{2})-(?:0430|1030|1430|2030|manual(?:[a-z0-9]{6})?)-(.+)$/.exec(batchId);
  if(!m||m[4]!==accountId.replaceAll(".","-"))return null;
  const start=Date.parse(m[1]+"-"+m[2]+"-"+m[3]+"T00:00:00+09:00");
  return Number.isFinite(start)?new Date(start).toISOString():null;
}

/** Ordinary Writer cohorts have exact batch/draft attribution, not assigned
 * experiment arms. Report their fixed-age measurements separately, excluding
 * duplicated or missing source draft IDs from every measured denominator.
 * No new database reads, no inference of missing snapshots as zero. */
export function summarizeWriterCohort(posts:TrackedExperimentPost[],accountId:string,version:number,batchId:string,threshold=100,now=new Date()){
  if(!lightweightTrackingStart(batchId,accountId))return null;
  const matching=posts.filter(p=>p.account_id===accountId&&p.character_version===version&&p.draft_provenance?.batchId===batchId);
  const counts=new Map<string,number>();
  for(const p of matching)if(p.source_draft_id)counts.set(p.source_draft_id,(counts.get(p.source_draft_id)??0)+1);
  const eligible=new Set(eligibleTacticalPosts(matching,accountId,version).map(p=>p.id));
  const rows=matching.map(p=>{
    const s=p.performance_snapshots?.["72h"];
    const capture_state=captureState72(p.created_at,eligible.has(p.id),now);
    const status=!p.source_draft_id?"missing_source_draft":counts.get(p.source_draft_id)!>1?"duplicate_source_draft":eligible.has(p.id)?"measured":s?"outside_window_or_missing_exposure":capture_state==="missed"?"missed_snapshot":"awaiting_snapshot";
    const measured=status==="measured";
    return {post_id:p.id,source_draft_id:p.source_draft_id??null,created_at:p.created_at,capture_state,
      captured_at:s?.captured_at??null,age_hours:measured?(Date.parse(s!.captured_at!)-Date.parse(p.created_at))/3_600_000:null,
      impressions:measured?s!.metrics.impressions:null,reactions:measured?observedSnapshotReactions(s):null,status};
  });
  const measured=rows.filter(r=>r.status==="measured").map(r=>({post_id:r.post_id,arm:"variant" as const,created_at:r.created_at,captured_at:r.captured_at,age_hours:r.age_hours!,impressions:r.impressions!,reactions:r.reactions}));
  return {kind:"ordinary_writer_cohort" as const,published:rows.length,unmeasured:rows.length-measured.length,rows,captureCounts:captureCounts72(rows),...armSummary(measured,threshold),
    causal_effect_verified:false as const,deployment_authorized:false as const};
}
