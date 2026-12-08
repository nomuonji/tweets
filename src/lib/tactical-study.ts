/** Tactical studies are append-only research, never publication authorization. */
export type TacticalArm = "control" | "variant";
export type TacticalLabel = {post_id:string; arm:TacticalArm};
export type TacticalPost = {
  id:string; account_id:string; character_version?:number; created_at:string; text:string;
  performance_snapshots?:{"72h"?:{age_hours:number;captured_at?:string;metrics:{impressions:number|null}}};
};
export type TacticalObservation = {post_id:string;arm:TacticalArm;created_at:string;captured_at:string|null;age_hours:number;impressions:number};
export const eligibleTacticalPosts = (posts:TacticalPost[],account:string,version:number) => posts.filter(p=>{
  const s=p.performance_snapshots?.["72h"];
  return p.account_id===account&&p.character_version===version&&Number.isFinite(Date.parse(p.created_at))&&
    !!s&&s.age_hours>=72&&s.age_hours<78&&typeof s.metrics.impressions==="number"&&Number.isFinite(s.metrics.impressions)&&s.metrics.impressions>=0;
});
export function bindTacticalObservations(posts:TacticalPost[],account:string,version:number,labels:TacticalLabel[]):TacticalObservation[]{
  const eligible=eligibleTacticalPosts(posts,account,version);
  const ids=new Set(eligible.map(p=>p.id));
  if(ids.size!==eligible.length)throw Error("Duplicate source post");
  const by=new Map(labels.map(l=>[l.post_id,l.arm]));
  if(by.size!==labels.length||by.size!==ids.size||labels.some(l=>!ids.has(l.post_id)||!["control","variant"].includes(l.arm)))throw Error("Classify every eligible post exactly once; no cherry-picking or foreign posts");
  return eligible.map(p=>{
    const s=p.performance_snapshots!["72h"]!;
    return {post_id:p.id,arm:by.get(p.id)!,created_at:p.created_at,captured_at:s.captured_at??null,age_hours:s.age_hours,impressions:s.metrics.impressions!};
  }).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||a.post_id.localeCompare(b.post_id));
}
function armSummary(rows:TacticalObservation[],threshold:number) {
  const x=rows.map(r=>r.impressions).sort((a,b)=>a-b);
  const n=x.length;
  return {n,median:n?(x[Math.floor((n-1)/2)]+x[Math.floor(n/2)])/2:null,atOrAbove:x.filter(v=>v>=threshold).length,zeros:x.filter(v=>v===0).length,min:n?x[0]:null,max:n?x[n-1]:null};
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
