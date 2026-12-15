import assert from "node:assert/strict";
import {isBudgeted,estimateReadReservation,reserveReadBudget,settleReadBudget,batchUsage,DAILY_LIMIT,GENERAL_LIMIT,RESERVE_ROWS,SMALL_RESERVE_ROWS,WRITER_STAGE_RESERVE_ROWS,readBudgetStatus} from "../workers/d1-operational-shadow/read-budget.mjs";
import {dataEndpoint,recentPostWindow,READ_ONLY_CHECK_SQL} from "../workers/d1-operational-shadow/data-store.mjs";
import {isWriterPriority} from "../workers/d1-operational-shadow/writer-budget-priority.mjs";
import {webcrypto} from "node:crypto";
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const days=new Map();let queryCalls=0;
const db={prepare(sql){return {bind(...p){return {async run(){
  if(sql.startsWith("INSERT INTO data_read_budget")){
    const [day,amount,cap]=p,old=days.get(day)??0;
    if(old+amount>cap)return {meta:{changes:0}};
    days.set(day,old+amount);return {meta:{changes:1}};
  }
  if(sql.startsWith("UPDATE data_read_budget")){
    const [delta,day,min]=p,old=days.get(day);
    if(old<min)throw Error("invalid settlement");
    days.set(day,old+delta);return {meta:{changes:1}};
  }
  throw Error("unexpected SQL");
},async first(){if(sql.startsWith("SELECT charged_rows"))return days.has(p[0])?{charged_rows:days.get(p[0]),admitted_requests:1}:null;if(sql.startsWith("SELECT digest FROM data_commit_receipts"))return null;return {mode:"active",epoch:2};}};}};},async batch(){
  queryCalls++;
  return [{results:[{generation:0}],meta:{rows_read:1,rows_written:0}},{results:[],meta:{rows_read:19,rows_written:0}}];
}};
const now=new Date("2026-12-11T23:59:59Z");
const reservations=await Promise.all(Array.from({length:10},()=>reserveReadBudget(db,now)));
assert.equal(reservations.filter(Boolean).length,GENERAL_LIMIT/RESERVE_ROWS);
assert.equal(days.get("2026-12-11"),GENERAL_LIMIT);
await settleReadBudget(db,reservations[0],{rowsRead:10});
assert.equal(days.get("2026-12-11"),GENERAL_LIMIT-RESERVE_ROWS+200);
assert.equal(await reserveReadBudget(db,now),null);
await settleReadBudget(db,reservations[1],{rowsRead:null});
assert.equal(days.get("2026-12-11"),GENERAL_LIMIT-RESERVE_ROWS+200);
assert(await reserveReadBudget(db,new Date("2026-12-12T00:00:00Z")));
assert.deepEqual(batchUsage([{meta:{rows_read:2,rows_written:0}},{meta:{rows_read:3,rows_written:1}}]),{rowsRead:5,rowsWritten:1});
assert.equal(batchUsage([{meta:{rows_read:2}},{}]).rowsRead,null);
assert.equal(isBudgeted("scheduler","query","posts"),false);
assert.equal(isBudgeted("refresh","commit"),false);
assert.equal(isBudgeted("source","query","drafts"),false);
assert.equal(isBudgeted("data","query","external_post_observations"),true);
const today=new Date().toISOString().slice(0,10);
days.set(today,DAILY_LIMIT);
const request=collectionPath=>new Request("https://example.invalid/v1/publisher/data/query",{method:"POST",body:JSON.stringify({collectionPath,limit:1})});
assert.equal((await dataEndpoint(request("external_posts"),db,"data")).status,429);
assert.equal(queryCalls,0);
assert.equal((await dataEndpoint(request("drafts"),db,"source")).status,200);
assert.equal((await dataEndpoint(request("external_posts"),db,"scheduler")).status,200);
assert.equal(queryCalls,2);
console.log("D1 admission: concurrent reservation, UTC reset, unknown spend, and publisher-priority regressions passed.");

const before=days.get(today);
const statusResponse=await dataEndpoint(new Request("https://example.invalid/v1/publisher/data/budget-status"),db,"data");
assert.equal(statusResponse.status,200);
const {budget}=await statusResponse.json();
assert.equal(budget.chargedRows,DAILY_LIMIT);
assert.equal(budget.canAdmit,false);
assert.equal(budget.remainingRows,0);
assert.equal(budget.providerQuotaVerified,false);
assert.equal(days.get(today),before);
assert.equal(queryCalls,2);
const reset=await readBudgetStatus(db,new Date("2027-01-01T00:00:00Z"));
assert.equal(reset.chargedRows,0);
assert.equal(reset.canAdmit,true);
assert.equal(reset.resetAt,"2027-01-02T00:00:00.000Z");
const partialDay="2027-01-03";
days.set(partialDay,DAILY_LIMIT-RESERVE_ROWS+1);
const partial=await readBudgetStatus(db,new Date(partialDay+"T12:00:00Z"));
assert.equal(partial.remainingRows,RESERVE_ROWS-1);
assert.equal(partial.canAdmit,false);
assert.equal((await dataEndpoint(new Request("https://example.invalid/v1/publisher/data/budget-status"),db,"unknown")).status,403);
console.log("D1 quota status: no mutation, next UTC day, partial reservation headroom, auth.");

const priorityDay=new Date("2027-01-05T12:00:00Z");
const low=await Promise.all(Array.from({length:8},()=>reserveReadBudget(db,priorityDay,false)));
assert.equal(low.filter(Boolean).length,5);
const protectedState=await readBudgetStatus(db,priorityDay);
assert.equal(protectedState.canAdmit,false);
assert.equal(protectedState.writerCanAdmit,true);
assert.equal(protectedState.generalRemainingRows,0);
assert.equal(protectedState.remainingRows,150000);
const high=await Promise.all(Array.from({length:6},()=>reserveReadBudget(db,priorityDay,true)));
assert.equal(high.filter(Boolean).length,3);
assert.equal((await readBudgetStatus(db,priorityDay)).writerCanAdmit,false);
assert.equal(days.get("2027-01-05"),DAILY_LIMIT);

const packetId="lw-20261212-2030-threads_example";
const runId="tweets-draft-replenishment--20261212--2030";
const accountId="threads_example";
const runQuery={collectionPath:"buzz_fallback_packets",filters:[{field:"writerRoutineRunId",op:"==",value:runId}],orders:[],limit:7,offset:0};
const pendingQuery={collectionPath:"buzz_fallback_packets",filters:[{field:"workAccountId",op:"==",value:accountId},{field:"status",op:"in",value:["ready_for_harness","processing"]}],orders:[],limit:1,offset:0};
const packet={status:"ready_for_harness",staged_by:"chatgpt-routine-worker",workAccountId:accountId,writerRoutineRunId:runId,sourceMode:"lightweight",lightweightWriterPacket:{schemaVersion:1,runId:packetId,accountId,characterVersion:3,drafts:[{text:"example"}]}};
const body={id:"writer-commit-test",epoch:2,checks:{collections:[],documents:[]},mutations:[{path:"buzz_fallback_packets",id:packetId,expectedRevision:null,op:"set",payload:JSON.stringify(packet),createdAt:"2026-12-12T12:00:00Z"}]};
assert.equal(isWriterPriority("source","query",runQuery),true);
assert.equal(isWriterPriority("source","query",pendingQuery),true);
assert.equal(isWriterPriority("source","commit",body),true);
for(const invalid of [{...runQuery,limit:8},{...runQuery,count:true},{...runQuery,after:["x"]},{...runQuery,shadow:true},{...runQuery,collectionPath:"posts"}])assert.equal(isWriterPriority("source","query",invalid),false);
assert.equal(isWriterPriority("data","query",runQuery),false);
assert.equal(isWriterPriority("source","commit",{...body,mutations:[...body.mutations,{...body.mutations[0],path:"posts"}]}),false);
assert.equal(isWriterPriority("source","commit",{...body,mutations:[{...body.mutations[0],expectedRevision:"old"}]}),false);
assert.equal(isWriterPriority("source","commit",{...body,mutations:[{...body.mutations[0],id:"wrong"}]}),false);
assert.equal(isWriterPriority("source","commit",{...body,mutations:[{...body.mutations[0],payload:JSON.stringify({...packet,sourceMode:"strict"})}]}),false);
const send=(path,body)=>new Request("https://example.invalid/v1/publisher/data/"+path,{method:"POST",body:JSON.stringify(body)});
days.set(today,GENERAL_LIMIT);
const callsBefore=queryCalls;
assert.equal((await dataEndpoint(send("query",runQuery),db,"data")).status,429);
assert.equal((await dataEndpoint(send("query",runQuery),db,"source")).status,200);
assert.equal((await dataEndpoint(send("query",pendingQuery),db,"source")).status,200);
assert.equal((await dataEndpoint(send("commit",body),db,"source")).status,200);
assert.equal((await dataEndpoint(request("posts"),db,"relay")).status,200);
assert.equal((await dataEndpoint(request("posts"),db,"source")).status,429);
assert.equal(queryCalls,callsBefore+4);
days.set(today,DAILY_LIMIT);
assert.equal((await dataEndpoint(send("query",runQuery),db,"source")).status,429);
assert.equal((await dataEndpoint(request("posts"),db,"relay")).status,429);
assert.equal(queryCalls,callsBefore+4);
console.log("General workloads stop at 250k; exact Writer staging and authenticated Relay can use protected headroom but never exceed the existing 400k reservation cap.");

// A nearly full general ledger rejects a broad scan but still permits small
// strategy reads; a 50k reservation must not make a 13-record pool unavailable.
const smallDay=new Date("2027-01-06T12:00:00Z");
const smallDate="2027-01-06";
days.set(smallDate,GENERAL_LIMIT-3*SMALL_RESERVE_ROWS);
const small=await Promise.all(Array.from({length:4},()=>reserveReadBudget(db,smallDay,false,SMALL_RESERVE_ROWS)));
assert.equal(small.filter(Boolean).length,3);
assert.equal(days.get(smallDate),GENERAL_LIMIT);
assert.equal(await reserveReadBudget(db,smallDay,false,SMALL_RESERVE_ROWS),null);
await settleReadBudget(db,small[0],{rowsRead:100});
assert.equal(days.get(smallDate),GENERAL_LIMIT-SMALL_RESERVE_ROWS+200);
await settleReadBudget(db,small[1],{rowsRead:8000});
assert.equal(days.get(smallDate),GENERAL_LIMIT-SMALL_RESERVE_ROWS+200+3020);
await settleReadBudget(db,small[2],{rowsRead:null});
assert.equal(days.get(smallDate),GENERAL_LIMIT-SMALL_RESERVE_ROWS+200+3020);
assert.equal(await reserveReadBudget(db,smallDay,false,SMALL_RESERVE_ROWS),null);
assert.equal((await readBudgetStatus(db,smallDay)).writerStageCanAdmit,true);
await assert.rejects(()=>reserveReadBudget(db,smallDay,false,0),/invalid_read_reservation/);
const tactic={collectionPath:"strategy_preparation/career-decision-value-20261208/tactical_studies",orders:[{field:"created_at",direction:"desc"}],limit:20};
assert.equal(estimateReadReservation("data","query",tactic),SMALL_RESERVE_ROWS);
for(const x of [{...tactic,count:true},{...tactic,offset:201},{...tactic,limit:201},{...tactic,shadow:true},{...tactic,collectionPath:"posts"},{...tactic,collectionPath:"strategy_preparation/a/not_tactical_studies"}])assert.equal(estimateReadReservation("data","query",x),RESERVE_ROWS);
assert.equal(estimateReadReservation("source","query",runQuery,true),WRITER_STAGE_RESERVE_ROWS);
assert.equal(estimateReadReservation("relay","query",runQuery,true),RESERVE_ROWS);
assert.equal(estimateReadReservation("source","commit",body,true),WRITER_STAGE_RESERVE_ROWS);
const metadataCommit={...body,mutations:[{...body.mutations[0],path:"strategy_preparation"}]};
assert.equal(estimateReadReservation("data","commit",metadataCommit),SMALL_RESERVE_ROWS);
assert.equal(estimateReadReservation("data","commit",{...metadataCommit,checks:{collections:[],documents:[{path:"posts",id:"p"}]}}),RESERVE_ROWS);
days.set(today,GENERAL_LIMIT-SMALL_RESERVE_ROWS);
const narrowState=await readBudgetStatus(db);
assert.equal(narrowState.canAdmit,false);
assert.equal(narrowState.smallCanAdmit,true);
const broadDenied=await dataEndpoint(request("external_posts"),db,"data");
assert.equal(broadDenied.status,429);
assert.equal((await broadDenied.json()).reservationRows,RESERVE_ROWS);
assert.equal((await dataEndpoint(send("query",tactic),db,"data")).status,200);
assert.equal(days.get(today),GENERAL_LIMIT-SMALL_RESERVE_ROWS+200);
const smallDenied=await dataEndpoint(send("query",tactic),db,"data");
assert.equal(smallDenied.status,429);
assert.equal((await smallDenied.json()).reservationRows,SMALL_RESERVE_ROWS);
assert.equal((await dataEndpoint(send("query",runQuery),db,"source")).status,200);
assert.equal((await dataEndpoint(send("commit",body),db,"source")).status,200);
days.set(today,DAILY_LIMIT-WRITER_STAGE_RESERVE_ROWS);
const stageOnly=await readBudgetStatus(db);
assert.equal(stageOnly.writerCanAdmit,false);
assert.equal(stageOnly.writerStageCanAdmit,true);
assert.equal((await dataEndpoint(send("query",runQuery),db,"source")).status,200);
assert.equal((await dataEndpoint(send("query",runQuery),db,"source")).status,429);
console.log("Tiered D1 admission: real endpoint small-versus-broad, actual overrun, unknown outcomes, protected staging and mixed headroom regressions passed.");

// Manual exception is still a narrow Writer stage, never a quota bypass.
const manualRunId="tweets-draft-replenishment--20261214--manual";
const manualPacketId="lw-20261214-manual-threads_example";
const manualQuery={...runQuery,filters:[{...runQuery.filters[0],value:manualRunId}]};
const manualPacket={...packet,writerRoutineRunId:manualRunId,writerExecutionMode:"manual-owner-request",lightweightWriterPacket:{...packet.lightweightWriterPacket,runId:manualPacketId}};
const manualCommit={...body,mutations:[{...body.mutations[0],id:manualPacketId,payload:JSON.stringify(manualPacket)}]};
assert.equal(isWriterPriority("source","query",manualQuery),true);
assert.equal(isWriterPriority("source","commit",manualCommit),true);
assert.equal(isWriterPriority("data","query",manualQuery),false);
assert.equal(isWriterPriority("data","commit",manualCommit),false);
assert.equal(isWriterPriority("source","query",{...manualQuery,filters:[{...manualQuery.filters[0],value:"tweets-draft-replenishment--20261214--0130"}]}),false);
assert.equal(isWriterPriority("source","commit",{...manualCommit,mutations:[{...manualCommit.mutations[0],id:packetId}]}),false);
days.set(today,GENERAL_LIMIT);
assert.equal((await dataEndpoint(send("query",manualQuery),db,"source")).status,200);
assert.equal((await dataEndpoint(send("commit",manualCommit),db,"source")).status,200);
days.set(today,DAILY_LIMIT);
assert.equal((await dataEndpoint(send("commit",manualCommit),db,"source")).status,429);

// A new same-day manual request gets the same protected budget admission, not extra quota.
for(const tag of ["manualaa0001","manualaa0002"]){
  const rid="tweets-draft-replenishment--20261214--"+tag;
  const pid="lw-20261214-"+tag+"-threads_example";
  const q={...manualQuery,filters:[{...manualQuery.filters[0],value:rid}]};
  const p={...manualPacket,writerRoutineRunId:rid,lightweightWriterPacket:{...manualPacket.lightweightWriterPacket,runId:pid}};
  const c={...manualCommit,mutations:[{...manualCommit.mutations[0],id:pid,payload:JSON.stringify(p)}]};
  assert.equal(isWriterPriority("source","query",q),true);
  assert.equal(isWriterPriority("source","commit",c),true);
  assert.equal(isWriterPriority("data","commit",c),false);
  days.set(today,GENERAL_LIMIT);
  assert.equal((await dataEndpoint(send("query",q),db,"source")).status,200);
  assert.equal((await dataEndpoint(send("commit",c),db,"source")).status,200);
  days.set(today,DAILY_LIMIT);
  assert.equal((await dataEndpoint(send("commit",c),db,"source")).status,429);
}
assert.equal(isWriterPriority("source","query",{...manualQuery,filters:[{...manualQuery.filters[0],value:"tweets-draft-replenishment--20261214--manualabc"}]}),false);

// Regression: the real failure left 44k general rows but charged 50k for an
// indexed exact Writer batch and even a one-record idempotency receipt.
const tracked={collectionPath:"posts",filters:[{field:"draft_provenance.batchId",op:"==",value:"lw-20261214-manual-threads_plansetting"},{field:"account_id",op:"==",value:"threads_plansetting"},{field:"created_at",op:">=",value:"2026-12-13T15:00:00.000Z"}],orders:[{field:"created_at",direction:"asc"}],limit:200,offset:0};
const opId="a".repeat(64);
const receipt={...body,id:"agent-op-test",checks:{collections:[{path:"agent_operations",generation:0}],documents:[{path:"agent_operations",id:opId,revision:null}]},mutations:[{path:"agent_operations",id:opId,expectedRevision:null,op:"set",payload:JSON.stringify({status:"started"}),createdAt:"2026-12-15T00:00:00Z"}]};
const studyCommit={...metadataCommit,checks:{collections:[{path:"accounts",generation:1},{path:"strategy_preparation",generation:1}],documents:[{path:"accounts",id:accountId,revision:"rev"}]},mutations:[{...metadataCommit.mutations[0],path:"strategy_preparation/career/tactical_studies"}]};
assert.equal(estimateReadReservation("source","query",tracked),SMALL_RESERVE_ROWS);
assert.equal(estimateReadReservation("source","commit",receipt),SMALL_RESERVE_ROWS);
assert.equal(estimateReadReservation("source","commit",studyCommit),SMALL_RESERVE_ROWS);
for(const invalid of [{...tracked,count:true},{...tracked,shadow:true},{...tracked,offset:201},{...tracked,filters:tracked.filters.slice(0,2)},{...tracked,filters:tracked.filters.map(f=>f.field==="account_id"?{...f,value:"wrong"}:f)},{...tracked,filters:tracked.filters.map(f=>f.field==="created_at"?{...f,value:"1970-01-01T00:00:00Z"}:f)}])assert.equal(estimateReadReservation("source","query",invalid),RESERVE_ROWS);
assert.equal(estimateReadReservation("source","query",{collectionPath:"agent_operations",limit:1}),RESERVE_ROWS);
assert.equal(estimateReadReservation("source","commit",{...receipt,mutations:[...receipt.mutations,{...receipt.mutations[0],id:"b".repeat(64)}]}),RESERVE_ROWS);
assert.equal(estimateReadReservation("source","commit",{...studyCommit,mutations:[{...studyCommit.mutations[0],path:"accounts"}]}),RESERVE_ROWS);
days.set(today,205632);
assert.equal((await dataEndpoint(send("query",tracked),db,"source")).status,200);
assert.equal((await dataEndpoint(send("commit",receipt),db,"source")).status,200);
assert.equal((await dataEndpoint(send("commit",studyCommit),db,"source")).status,200);
assert.equal((await dataEndpoint(request("external_posts"),db,"source")).status,429);
assert.equal(days.get(today),205632+600);

// Exact recent query: a complete narrow page avoids the historical scan;
// an incomplete one must fall back without losing a single old record.
const recent={collectionPath:"posts",filters:[{field:"account_id",op:"==",value:"a"},{field:"created_at",op:">=",value:"1970-01-01T00:00:00Z"}],orders:[{field:"created_at",direction:"desc"}],limit:2};
assert.equal(recentPostWindow(recent,new Date("2026-12-15T00:00:00Z")).filters[1].value,"2026-10-16T00:00:00Z");
for(const bad of [{...recent,count:true},{...recent,offset:1},{...recent,after:["x"]},{...recent,shadow:true},{...recent,orders:[{field:"created_at",direction:"asc"}]}])assert.equal(recentPostWindow(bad),null);
let narrowCount=2,calls=[],checkOK=1;
const probeDB={prepare(sql){return {bind(...args){return {sql,args,first:async()=>sql.includes("SELECT digest")?null:{mode:"active",epoch:2}}}}},async batch(stmts){calls.push(stmts);if(stmts[0].sql===READ_ONLY_CHECK_SQL)return [{results:[{ok:checkOK}],meta:{rows_read:3,rows_written:0}}];const bounded=!stmts[1].args.includes("1970-01-01T00:00:00Z");return [{results:[{generation:9}],meta:{rows_read:1,rows_written:0}},{results:Array.from({length:bounded?narrowCount:2},(_,i)=>({id:bounded?"new"+i:"full"+i})),meta:{rows_read:bounded?4:100,rows_written:0}}]}};
let ans=await dataEndpoint(send("query",recent),probeDB,"scheduler");assert.equal(ans.status,200);assert.deepEqual((await ans.json()).rows.map(r=>r.id),["new0","new1"]);assert.equal(calls.length,1);
calls=[];narrowCount=1;ans=await dataEndpoint(send("query",recent),probeDB,"scheduler");let res=await ans.json();assert.deepEqual(res.rows.map(r=>r.id),["full0","full1"]);assert.equal(res.rowsRead,106);assert.equal(calls.length,2);
calls=[];ans=await dataEndpoint(send("query",{...recent,expectedGeneration:8}),probeDB,"scheduler");assert.equal(ans.status,409);assert.equal(calls.length,1);
const validate={...body,mutations:[],checks:{collections:[{path:"posts",generation:9}],documents:[]}};
calls=[];ans=await dataEndpoint(send("commit",validate),probeDB,"scheduler");assert.equal(ans.status,200);assert.equal((await ans.json()).readOnly,true);assert.equal(calls.length,1);assert.deepEqual(calls[0].map(x=>x.sql),[READ_ONLY_CHECK_SQL]);
checkOK=0;ans=await dataEndpoint(send("commit",validate),probeDB,"scheduler");assert.equal(ans.status,409);

// Production 0015: an exact 34h+2s padded snapshot page now reads tens of
// rows, not thousands. Admit it without consuming the Writer-protected lane.
const captureQuery={collectionPath:"posts",filters:[{field:"created_at",op:">=",value:"2026-12-11T09:59:59.000Z"},{field:"created_at",op:"<",value:"2026-12-12T20:00:01.000Z"}],orders:[{field:"created_at",direction:"asc"}],limit:200,offset:0};
assert.equal(estimateReadReservation("data","query",captureQuery),SMALL_RESERVE_ROWS);
assert.equal(estimateReadReservation("data","query",{...captureQuery,limit:101,offset:400,expectedGeneration:2}),SMALL_RESERVE_ROWS);
for(const invalid of [{...captureQuery,count:true},{...captureQuery,shadow:true},{...captureQuery,offset:401},{...captureQuery,limit:201},{...captureQuery,after:["x"]},{...captureQuery,filters:[captureQuery.filters[0]]},{...captureQuery,filters:[captureQuery.filters[0],{...captureQuery.filters[1],value:"2026-12-13T20:00:01.000Z"}]},{...captureQuery,orders:[{field:"created_at",direction:"desc"}]}])assert.equal(estimateReadReservation("data","query",invalid),RESERVE_ROWS);
days.set(today,GENERAL_LIMIT-SMALL_RESERVE_ROWS);
assert.equal((await dataEndpoint(send("query",captureQuery),db,"data")).status,200);
assert.equal(days.get(today),GENERAL_LIMIT-SMALL_RESERVE_ROWS+200);
assert.equal((await dataEndpoint(send("query",captureQuery),db,"data")).status,429);
assert.equal((await dataEndpoint(request("external_posts"),db,"data")).status,429);
console.log("Fixed-age indexed snapshot query reservation: exact bounded shape, no protected-lane bypass.");

// Real Relay's one-packet claim and bounded atomic draft+receipt save must not
// reserve 50k for an indexed transaction. Unknown outcomes still retain 10k.
const relayPacket={...packet,status:"processing"};
const relayClaim={...body,checks:{collections:[{path:"buzz_fallback_packets",generation:1}],documents:[{path:"buzz_fallback_packets",id:packetId,revision:"r"}]},mutations:[{...body.mutations[0],expectedRevision:"r",payload:JSON.stringify(relayPacket)}]};
const relayDraft={path:"drafts",id:"d",expectedRevision:null,op:"set",createdAt:"2026-12-12T12:00:00Z",payload:JSON.stringify({target_account_id:accountId,character_version:3,provenance:{batchId:packetId},generatedBy:"agent-hq:lightweight",text:"example",status:"scheduled"})};
const relaySave={...relayClaim,checks:{collections:[{path:"drafts",generation:1},{path:"posts",generation:1},{path:"accounts",generation:1},{path:"buzz_fallback_packets",generation:1}],documents:relayClaim.checks.documents},mutations:[{...relayClaim.mutations[0],payload:JSON.stringify({...relayPacket,status:"completed"})},relayDraft]};
for(const x of [relayClaim,relaySave])assert.equal(estimateReadReservation("relay","commit",x,true),WRITER_STAGE_RESERVE_ROWS);
for(const x of [{...relaySave,mutations:[...relaySave.mutations,{...relayDraft,path:"posts"}]},{...relaySave,mutations:[relaySave.mutations[0],{...relayDraft,expectedRevision:"old"}]},{...relaySave,mutations:[relaySave.mutations[0],{...relayDraft,payload:JSON.stringify({...JSON.parse(relayDraft.payload),target_account_id:"wrong"})}]},{...relaySave,checks:{...relaySave.checks,collections:[{path:"external_posts",generation:1}]}},{...relaySave,checks:{...relaySave.checks,documents:Array(501).fill(relaySave.checks.documents[0])}}])assert.equal(estimateReadReservation("relay","commit",x,true),RESERVE_ROWS);
assert.equal(estimateReadReservation("source","commit",relaySave,false),RESERVE_ROWS);
assert.equal(estimateReadReservation("relay","commit",relaySave,false),RESERVE_ROWS);
days.set(today,DAILY_LIMIT-WRITER_STAGE_RESERVE_ROWS);
assert.equal((await dataEndpoint(send("commit",relayClaim),db,"relay")).status,200);
assert.equal(days.get(today),DAILY_LIMIT-WRITER_STAGE_RESERVE_ROWS+200);
assert.equal((await dataEndpoint(send("commit",relaySave),db,"relay")).status,429);
assert.equal((await dataEndpoint(request("external_posts"),db,"relay")).status,429);
console.log("Bounded lightweight Relay commit admission: exact packet and draft mutation shapes only.");


// Diagnostic and recovery contracts: no raw error/ID leakage, no refund or
// retry for an unknown outcome, and no extra read to explain admission denial.
const savedWarn=console.warn, diagnostics=[];
console.warn=x=>diagnostics.push(JSON.parse(x));
try{
  const day=new Date().toISOString().slice(0,10);
  days.set(day,GENERAL_LIMIT);
  const denied=await dataEndpoint(request("external_posts"),db,"data");
  assert.equal(denied.status,429);
  const detail=await denied.json();
  assert.equal(detail.error,"data_read_budget_exhausted");
  assert.equal(detail.quotaDay,day);
  assert.equal(detail.resetAt,new Date(Date.parse(day+"T00:00:00Z")+86400000).toISOString());
  assert.equal(detail.writerPriority,false);
  assert.equal(detail.providerQuotaVerified,false);
  assert.equal(days.get(day),GENERAL_LIMIT);
  days.set(day,0);
  const failDb={prepare:db.prepare,batch:async()=>{throw Error("data_transaction_conflict private-payload");}};
  assert.equal((await dataEndpoint(request("external_posts"),failDb,"data")).status,409);
  assert.equal(days.get(day),RESERVE_ROWS);
  assert.equal(diagnostics.at(-1).reason,"transaction_conflict");
  assert.equal(diagnostics.at(-1).reservationRows,RESERVE_ROWS);
  const quotaDb={prepare:db.prepare,batch:async()=>{throw Error("daily read limit private-payload");}};
  const provider=await dataEndpoint(request("external_posts"),quotaDb,"data");
  assert.equal(provider.status,429);
  assert.deepEqual(await provider.json(),{error:"data_provider_quota_exhausted"});
  assert.equal(days.get(day),2*RESERVE_ROWS);
  assert.equal(diagnostics.at(-1).reason,"provider_quota");
  const unknownDb={prepare:db.prepare,batch:async()=>[{results:[{generation:0}],meta:{}},{results:[],meta:{}}]};
  assert.equal((await dataEndpoint(request("external_posts"),unknownDb,"data")).status,200);
  assert.equal(days.get(day),3*RESERVE_ROWS);
  assert.equal(diagnostics.at(-1).reason,"usage_unavailable");
  for(const [reason,run] of [["update_not_confirmed",async()=>({meta:{changes:0}})],
      ["update_failed_or_unknown",async()=>{throw Error("private-payload");}]]){
    const settlementDb={prepare:()=>({bind:()=>({run})})};
    await settleReadBudget(settlementDb,{day,amount:RESERVE_ROWS},{rowsRead:2},{role:"data",operation:"query",writerPriority:false});
    assert.equal(diagnostics.at(-1).event,"d1_budget_settlement_unconfirmed");
    assert.equal(diagnostics.at(-1).reason,reason);
    assert.equal(days.get(day),3*RESERVE_ROWS);
  }
  assert(!JSON.stringify(diagnostics).includes("private-payload"));
}finally{console.warn=savedWarn;}
console.log("D1 outage diagnostics: admission/reset, failure, missing metrics and unconfirmed settlement.");
