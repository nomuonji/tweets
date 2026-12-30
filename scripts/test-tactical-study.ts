import assert from "node:assert/strict";
import {D1Store} from "../src/lib/d1/firestore-compat";
import {createTacticalStudyListReaders} from "../src/lib/services/tactical-study-service";
import {observedReactions,bindTacticalObservations,summarizeTacticalObservations,summarizeTrackedExperiment,summarizeWriterCohort,lightweightTrackingStart,type TacticalPost,type TacticalLabel} from "../src/lib/tactical-study";
const post=(id:string,v:number|null,imp:number|null,age:number,day:number,account="a"):TacticalPost=>({id,account_id:account,character_version:v??undefined,text:id,created_at:"2026-12-"+String(day).padStart(2,"0")+"T00:00:00Z",performance_snapshots:{"72h":{age_hours:age,captured_at:new Date(Date.UTC(2026,11,day)+age*3_600_000).toISOString(),metrics:{impressions:imp}}}});
const p=[post("a",2,0,72,1),post("b",2,100,77.9,2),post("c",2,120,73,3),post("d",2,50,73,4),post("old",1,900,73,5),post("missing",null,99,73,5),post("late",2,900,78,5),post("null",2,null,73,5),post("foreign",2,900,73,5,"b")];
const labels:TacticalLabel[]=[{post_id:"a",arm:"control"},{post_id:"b",arm:"variant"},{post_id:"c",arm:"variant"},{post_id:"d",arm:"control"}];
const rows=bindTacticalObservations(p,"a",2,labels);
assert.equal(rows.length,4);
assert.equal(rows[0].impressions,0);
assert.throws(()=>bindTacticalObservations(p,"a",2,labels.slice(1)),/every eligible/);
assert.throws(()=>bindTacticalObservations(p,"a",2,[...labels,{post_id:"old",arm:"variant"}]),/every eligible/);
assert.throws(()=>bindTacticalObservations(p,"a",2,[...labels,{post_id:"a",arm:"variant"}]),/every eligible/);
assert.throws(()=>bindTacticalObservations([...p,p[0]],"a",2,labels),/Duplicate/);
const result=summarizeTacticalObservations(rows,100,5);
assert.equal(result.overall.control.median,25);
assert.equal(result.overall.variant.median,110);
assert.equal(result.overall.variant.atOrAbove,2);
assert.equal(result.overall.control.zeros,1);
assert.equal(result.overall.direction,"insufficient");
assert.equal(result.temporal,"insufficient");
assert.equal(result.causal_effect_verified,false);
assert.equal(result.deployment_authorized,false);
const reverse=Array.from({length:20},(_,i)=>({post_id:"p"+i,arm:i%2===0?"control" as const:"variant" as const,created_at:new Date(Date.UTC(2026,0,i+1)).toISOString(),captured_at:null,age_hours:73,impressions:i<10?(i%2===0?100:200):(i%2===0?200:100)}));
const temporal=summarizeTacticalObservations(reverse);
assert.equal(temporal.temporal,"inconsistent");
assert.equal(temporal.overall.direction,"tie");
assert.equal(temporal.early.direction,"variant_higher");
assert.equal(temporal.late.direction,"control_higher");
assert.equal(summarizeTacticalObservations(rows.filter(r=>r.impressions===0)).overall.ratio,null);
assert.equal(summarizeTacticalObservations([]).overall.control.median,null);
// Zero exposure is not zero reaction, and missing counters cannot be
// counted as successful or unsuccessful content.
const observed=p.map(x=>({...x,performance_snapshots:{"72h":{...x.performance_snapshots!["72h"]!,capture_source:"threads_insights" as const,metrics:{...x.performance_snapshots!["72h"]!.metrics,...(x.id==="a"||x.id==="b"?{likes:0,replies:0,reposts_or_rethreads:0,quotes:0,reaction_counters_missing:[]}:x.id==="c"?{likes:2,replies:1,reposts_or_rethreads:0,quotes:1,reaction_counters_missing:[]}:{})}}}}));
// A legacy list snapshot can falsely claim complete coverage with placeholder zeros.
const legacy={...observed[0],performance_snapshots:{"72h":{...observed[0].performance_snapshots["72h"],capture_source:undefined}}};
assert.equal(bindTacticalObservations([legacy],"a",2,[{post_id:"a",arm:"control"}])[0].reactions,null);
const tracked=bindTacticalObservations(observed,"a",2,labels);
assert.deepEqual(tracked.map(x=>x.reactions),[0,0,4,null]);
const reactions=summarizeTacticalObservations(tracked,100,5).overall;
assert.equal(reactions.control.reactionMeasured,1);
assert.equal(reactions.control.reactionUnknown,1);
assert.equal(reactions.control.zeroReactions,1);
assert.equal(reactions.control.exposedZeroReactionRate,null);
assert.equal(reactions.variant.exposedMeasured,2);
assert.equal(reactions.variant.exposedZeroReactionRate,0.5);
assert.equal(reactions.variant.zeroReactionRate,0.5);
assert.equal(reactions.variant.reactionsPerImpression,4/220);
assert.equal(result.overall.control.zeroReactionRate,null);
assert.equal(result.overall.control.reactionUnknown,2);
console.log("Tactical study regression passed");

// Exact batch grouping excludes other persona versions and unrelated batches;
// duplicate candidate IDs are not allowed to inflate either arm.
const trackedPosts=observed.map(x=>({...x,source_draft_id:"draft-"+x.id,draft_provenance:{batchId:x.id==="d"?"other":"trial",candidateId:x.id,structure:x.id==="a"?"A":"B"}}));
const trackedResult=summarizeTrackedExperiment(trackedPosts,"a",2,"trial",100);
assert.equal(trackedResult.published,5); // a,b,c,late,null (no current snapshot for latter two)
assert.equal(trackedResult.arms.find(a=>a.arm==="A")?.zeroReactions,1);
assert.equal(trackedResult.arms.find(a=>a.arm==="B")?.n,2);
assert.equal(trackedResult.arms.find(a=>a.arm==="B")?.unmeasured,2);
const duplicated=summarizeTrackedExperiment([...trackedPosts,{...trackedPosts[1],id:"duplicate",source_draft_id:"draft-duplicate"}],"a",2,"trial",100);
assert.equal(duplicated.rows.filter(r=>r.status==="duplicate_candidate").length,2);
assert.equal(duplicated.arms.find(a=>a.arm==="B")?.n,1);
assert.equal(duplicated.causal_effect_verified,false);


// Actual timestamps, not the rounded age field, determine whether a new
// tactical study or prospective experiment has valid fixed-age evidence.
const timing=(id:string,age:number,actualAge:number|null):TacticalPost=>{
  const p=post(id,2,100,age,1);
  const snapshot=p.performance_snapshots!["72h"]!;
  snapshot.captured_at=actualAge===null?undefined:new Date(Date.parse(p.created_at)+actualAge*3_600_000).toISOString();
  return p;
};
const timingPosts=[
  timing("missing-time",73,null),
  timing("early-time",73,71.99),
  timing("late-time",77.99,78),
  timing("rounded-in-window",78,78-1/3600000),
  timing("valid-start",72,72),
];
const validTimingLabels:TacticalLabel[]=[{post_id:"rounded-in-window",arm:"control"},{post_id:"valid-start",arm:"variant"}];
const timingRows=bindTacticalObservations(timingPosts,"a",2,validTimingLabels);
assert.equal(timingRows.length,2);
assert.ok(timingRows.find(r=>r.post_id==="rounded-in-window")!.age_hours<78);
assert.throws(()=>bindTacticalObservations(timingPosts,"a",2,[...validTimingLabels,{post_id:"missing-time",arm:"control"}]),/every eligible/);
const timingTracked=summarizeTrackedExperiment(timingPosts.map(p=>({...p,source_draft_id:"draft-"+p.id,draft_provenance:{batchId:"timing",candidateId:p.id,structure:"A"}})),"a",2,"timing");
assert.equal(timingTracked.arms[0].n,2);
assert.equal(timingTracked.arms[0].unmeasured,3);
assert.equal(timingTracked.rows.find(r=>r.candidate_id==="missing-time")?.age_hours,null);
assert.equal(timingTracked.rows.find(r=>r.candidate_id==="late-time")?.status,"outside_window_or_missing_exposure");
assert.ok(timingTracked.rows.find(r=>r.candidate_id==="rounded-in-window")!.age_hours!<78);
console.log("Tactical experiment actual observation-time regression passed.");

assert.equal(lightweightTrackingStart("lw-20261214-manual-threads_plansetting","threads_plansetting"),"2026-12-13T15:00:00.000Z");
assert.equal(lightweightTrackingStart("lw-20261215-manualm47a01-threads_elk-2086006","threads_elk.2086006"),"2026-12-14T15:00:00.000Z");
assert.equal(lightweightTrackingStart("lw-20261214-manual-threads_plansetting","other"),null);
assert.equal(lightweightTrackingStart("legacy-batch","threads_plansetting"),null);
assert.equal(lightweightTrackingStart("lw-20261314-manual-threads_plansetting","threads_plansetting"),null);

// Ordinary Writer records have no candidateId or arm. The exact batch/source
// linkage is sufficient for descriptive measurement, never an experiment.
const writerBatch="lw-20261201-manual-a";
const writerPosts=observed.map(x=>({...x,source_draft_id:"draft-"+x.id,draft_provenance:{batchId:x.id==="d"?"other":writerBatch}}));
const cohort=summarizeWriterCohort(writerPosts,"a",2,writerBatch)!;
assert.equal(cohort.published,5);
assert.equal(cohort.n,3);
assert.equal(cohort.unmeasured,2);
assert.equal(cohort.median,100);
assert.equal(cohort.zeros,1);
assert.equal(cohort.zeroReactions,2);
assert.equal(cohort.reactionSum,4);
assert.equal(cohort.causal_effect_verified,false);
assert.equal(summarizeTrackedExperiment(writerPosts,"a",2,writerBatch).arms.length,0);
assert.equal(summarizeWriterCohort(writerPosts,"a",2,"trial"),null);
const duplicates=summarizeWriterCohort([...writerPosts,{...writerPosts[1],id:"duplicate"}, {...writerPosts[2],id:"missing-draft",source_draft_id:undefined}],"a",2,writerBatch)!;
assert.equal(duplicates.rows.filter(r=>r.status==="duplicate_source_draft").length,2);
assert.equal(duplicates.rows.filter(r=>r.status==="missing_source_draft").length,1);
assert.equal(duplicates.n,2);
assert.equal(duplicates.rows.find(r=>r.post_id==="late")?.impressions,null);
assert.equal(duplicates.rows.find(r=>r.post_id==="null")?.impressions,null);
console.log("Ordinary Writer cohort measurement preserves missingness and source uniqueness.");

// The observation clock, not the existence of a snapshot, determines whether
// an unmeasured record can still be captured. Missing exposure is never zero.
const clock=new Date("2026-12-15T12:00:00Z");
const cases=[71.99,72,77.99,78,100].map((age,i)=>({id:"age-"+i,account_id:"a",character_version:2,text:"x",created_at:new Date(clock.getTime()-age*3_600_000).toISOString(),source_draft_id:"d-"+i,draft_provenance:{batchId:writerBatch}}));
const expired=summarizeWriterCohort(cases,"a",2,writerBatch,100,clock)!;
assert.deepEqual(expired.rows.map(r=>r.capture_state),["not_due","due","due","missed","missed"]);
assert.deepEqual(expired.captureCounts,{captured:0,not_due:1,due:2,missed:2,invalid_timestamp:0});
assert.equal(expired.rows[3].status,"missed_snapshot");
assert.equal(expired.n,0);
assert.equal(expired.zeros,0);
assert.equal(expired.median,null);
const armsWithExpiry=summarizeTrackedExperiment(cases.map(p=>({...p,draft_provenance:{...p.draft_provenance,candidateId:p.id,structure:"A"}})),"a",2,writerBatch,100,clock);
assert.deepEqual(armsWithExpiry.captureCounts,expired.captureCounts);
assert.equal(armsWithExpiry.arms[0].captureCounts.missed,2);
assert.equal(armsWithExpiry.rows[4].status,"missed_snapshot");
assert.equal(armsWithExpiry.arms[0].n,0);
console.log("Fixed-age missed-window classification regression passed.");

// Legacy snapshots and incomplete counters must not enter the reaction denominator.
const zeros={likes:0,replies:0,reposts_or_rethreads:0,quotes:0};
assert.equal(observedReactions(zeros),null);
assert.equal(observedReactions({...zeros,reaction_counters_missing:["quotes"]}),null);
assert.equal(observedReactions({...zeros,quotes:null,reaction_counters_missing:[]}),null);
assert.equal(observedReactions({...zeros,reaction_counters_missing:[]}),0);

/** Exact D1 adapter operation fixture. No real transport or DB is used. */
async function verifyRenderedStudyReads(){
  const collectionPath="strategy_preparation";
  const requests:Array<{op:string;body:any}>=[];
  let liveRevision=7, exists=true, failChild=false;
  const timestamp="2026-12-29T00:00:00.000Z";
  const docRow=(id:string,data:Record<string,unknown>)=>({id,payload_json:JSON.stringify(data),revision:"fixture-r1",created_at:timestamp,updated_at:timestamp});
  const store=new D1Store(async <T>(op:string,body?:unknown):Promise<T>=>{
    const spec=body as any;
    requests.push({op,body:spec});
    if(op==="get"){
      assert.equal(spec.collectionPath,collectionPath);
      assert.equal(spec.id,"strategy-a");
      return {generation:1,row:exists?docRow("strategy-a",{id:"strategy-a",revision:liveRevision,account_id:"account-a"}):null} as unknown as T;
    }
    assert.equal(op,"query");
    assert.equal(spec.collectionPath,collectionPath+"/strategy-a/tactical_studies");
    assert.deepEqual(spec.filters,[]);
    assert.deepEqual(spec.orders,[{field:"created_at",direction:"desc"}]);
    assert.equal(spec.limit,20);
    assert.equal(spec.offset,0);
    if(failChild)throw Error("fixture quota failure");
    return {generation:2,order:["created_at","__name__"],rows:[
      docRow("retrospective",{strategy_id:"strategy-a",strategy_revision:7,character_version:2,mode:"retrospective",observations:tracked,threshold:100,min_per_arm:5,created_at:timestamp}),
      docRow("offline",{strategy_id:"strategy-a",strategy_revision:6,character_version:1,mode:"offline_plan",observations:[],threshold:100,min_per_arm:5,created_at:"2026-12-28T00:00:00.000Z"})
    ]} as unknown as T;
  });
  const reader=createTacticalStudyListReaders(store as unknown as FirebaseFirestore.Firestore);
  const rendered={id:"strategy-a",revision:7};
  const before=await reader.listTacticalStudies("strategy-a",20);
  assert.deepEqual(requests.map(r=>r.op),["get","query"]);
  const exactQuery=requests[1].body;
  requests.length=0;
  const after=await reader.listTacticalStudiesForRenderedStrategy(rendered,20);
  assert.deepEqual(requests,[{op:"query",body:exactQuery}]);
  assert.deepEqual(after,before,"same displayed revision preserves all study results and denominators");
  assert.deepEqual(after.items.map(s=>s.historical_revision),[false,true]);
  assert.equal(after.items[0].result?.overall.control.median,25);
  assert.equal(after.items[0].result?.overall.control.zeroReactions,1);
  assert.equal(after.items[1].result,null);
  assert.ok(after.items.every(s=>s.deployment_authorized===false&&s.causal_effect_verified===false));
  // A concurrent parent revision does not falsely turn the displayed snapshot
  // into a live one. The dashboard compares to its displayed revision; the
  // standalone endpoint still reads the actual current revision.
  liveRevision=8;
  const fresh=await reader.listTacticalStudies("strategy-a",20);
  assert.deepEqual(fresh.items.map(s=>s.historical_revision),[true,true]);
  requests.length=0;
  assert.deepEqual(await reader.listTacticalStudiesForRenderedStrategy(rendered,20),after);
  assert.equal(requests.length,1);
  // An absent current parent remains a hard failure for standalone MCP.
  exists=false;
  await assert.rejects(reader.listTacticalStudies("strategy-a",20),/Strategy not found/);
  exists=true;
  requests.length=0;
  await reader.listTacticalStudiesForRenderedStrategy({id:rendered.id,revision:NaN},20);
  assert.deepEqual(requests.map(r=>r.op),["get","query"],"invalid snapshot revision falls back to live parent read");
  requests.length=0;
  await assert.rejects(reader.listTacticalStudiesForRenderedStrategy({id:"../other",revision:7},20));
  assert.equal(requests.length,0);
  failChild=true;
  await assert.rejects(reader.listTacticalStudiesForRenderedStrategy(rendered,20),/quota failure/);
  assert.deepEqual(requests.map(r=>r.op),["query"],"query failure propagates without retry or extra parent read");
  console.log("Rendered strategy fixture: 2 D1 operations -> 1, exact child query and study outcomes unchanged; standalone live checks preserved.");
}
verifyRenderedStudyReads().catch(error=>{console.error(error);process.exitCode=1;});
