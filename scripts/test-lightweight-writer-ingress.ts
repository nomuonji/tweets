import assert from "node:assert/strict";
import { writerPacketId,verifyWriterGrant,assertWriterRunCapacity,stageLightweightWriter,getLightweightWriterPacket } from "../src/lib/services/lightweight-writer-ingress";
import { adminDb } from "../src/lib/firebase/admin";
import { MAX_AGENT_DRAFTS, lightweightWriterGap } from "../src/lib/services/draft-service";
assert.equal(MAX_AGENT_DRAFTS,15);
assert.equal(lightweightWriterGap(5),10);
assert.equal(lightweightWriterGap(14),1);
assert.equal(lightweightWriterGap(15),0);
assert.equal(lightweightWriterGap(16),0);
const runId="tweets-draft-replenishment--20261212--2030", accountId="threads_test";
const grant="abcdefghijklmno.pqrstuvwxyz";
const valid={writerGrant:grant,accountId,characterVersion:2,drafts:[{text:"A normal original post."}]};
const id=writerPacketId(runId,accountId);
assert.equal(id,"lw-20261212-2030-threads_test");
const manualRunId="tweets-draft-replenishment--20261214--manual";
const manualId=writerPacketId(manualRunId,accountId);
assert.equal(manualId,"lw-20261214-manual-threads_test");
const repeatRunId="tweets-draft-replenishment--20261214--manualaa0002";
const repeatId=writerPacketId(repeatRunId,accountId);
assert.equal(repeatId,"lw-20261214-manualaa0002-threads_test");
assert.equal(writerPacketId(repeatRunId,"a".repeat(55)).length,80);
assert.throws(()=>writerPacketId("tweets-draft-replenishment--20261214--manualabc",accountId));
assert.throws(()=>writerPacketId("tweets-draft-replenishment--20261214--0130",accountId));
assert.throws(()=>writerPacketId("arbitrary",accountId));
assert.throws(()=>assertWriterRunCapacity(Array.from({length:6},()=>({lightweightWriterPacket:{drafts:[1]}})),accountId,1));
assert.throws(()=>assertWriterRunCapacity(Array.from({length:4},()=>({lightweightWriterPacket:{drafts:[1,2,3,4,5]}})),accountId,1));
assert.throws(()=>assertWriterRunCapacity([{workAccountId:accountId,lightweightWriterPacket:{drafts:[1]}}],accountId,1));
const now=Date.now(),expiresAt=Math.floor(now/1000)+250;
async function main(){
 const fetcher=async(url:RequestInfo|URL,init?:RequestInit)=>{
   assert.equal(String(url),"https://my-portal-agent.netlify.app/internal/tweets-writer-claim");
   assert.equal(init?.redirect,"error");assert.equal(init?.method,"POST");
   return Response.json({authorized:true,runId,expiresAt});
 };
 assert.deepEqual(await verifyWriterGrant(grant,fetcher,now),{runId,expiresAt});
 await assert.rejects(verifyWriterGrant(grant,async()=>Response.json({authorized:true,runId:"tweets-draft-replenishment--20261214--0130",expiresAt}),now),/invalid/);
 assert.deepEqual(await verifyWriterGrant(grant,async()=>Response.json({authorized:true,runId:manualRunId,expiresAt}),now),{runId:manualRunId,expiresAt});
 await assert.rejects(verifyWriterGrant(grant,async()=>Response.json({authorized:true,runId,expiresAt:Math.floor(now/1000)-1}),now),/invalid/);
 await assert.rejects(verifyWriterGrant(grant,async()=>new Response(null,{status:403}),now),/403/);
 const docs=new Map<string,any>();
 docs.set("accounts/"+accountId,{platform:"threads",autoPostEnabled:true,character_version:2,minPostLength:5,maxPostLength:100});
 const snapshot=(key:string)=>({id:key.split("/").pop(),exists:docs.has(key),data:()=>docs.get(key),get:(field:string)=>field.split(".").reduce((a,b)=>a?.[b],docs.get(key))});
 function collection(path:string,filters:any[]=[] , cap=1000):any{return {doc:(key:string)=>({key:path+"/"+key,get:async()=>snapshot(path+"/"+key)}),where:(k:string,op:string,v:any)=>collection(path,[...filters,[k,op,v]],cap),limit:(n:number)=>collection(path,filters,n),query:true,async get(){const rows=Array.from(docs.keys()).filter(k=>k.startsWith(path+"/")&&filters.every(([field,op,v])=>op==="=="?snapshot(k).get(field)===v:v.includes(snapshot(k).get(field)))).slice(0,cap).map(snapshot);return {docs:rows,empty:rows.length===0};}}}
 const store={collection,getAll:async(...refs:any[])=>refs.map(r=>snapshot(r.key)),runTransaction:async(fn:any)=>fn({get:async(ref:any)=>ref.query?ref.get():snapshot(ref.key),create:(ref:any,data:any)=>{assert(!docs.has(ref.key));docs.set(ref.key,data);}})} as unknown as typeof adminDb;
 const verify=async()=>({runId,expiresAt});
 await assert.rejects(stageLightweightWriter(valid,store,async()=>{throw Error("claim rejected")}),/claim rejected/);
 assert(!docs.has("buzz_fallback_packets/"+id));
 await assert.rejects(stageLightweightWriter({...valid,characterVersion:1},store,verify),/character version/);
 await assert.rejects(stageLightweightWriter({...valid,drafts:[{text:"x"}]},store,verify),/length/);
 docs.set("buzz_fallback_packets/previous",{workAccountId:accountId,status:"processing"});
 await assert.rejects(stageLightweightWriter(valid,store,verify),/unresolved/);
 docs.delete("buzz_fallback_packets/previous");
 const staged=await stageLightweightWriter(valid,store,verify);
 assert.equal(staged.status,"ready_for_harness");
 assert.equal(staged.replayed,false);
 assert.equal((await stageLightweightWriter(valid,store,verify)).replayed,true);
 await assert.rejects(stageLightweightWriter({...valid,drafts:[{text:"Different text."}]},store,verify),/different input/);
 assert.equal((await getLightweightWriterPacket(id,store)).verifiedDraftIds.length,0);
 const row=docs.get("buzz_fallback_packets/"+id);
 row.status="completed";row.saved_accounts=[{accountId,draftIds:["one","missing","wrong"]}];
 docs.set("drafts/one",{target_account_id:accountId,character_version:2,text:valid.drafts[0].text,provenance:{batchId:id}});
 docs.set("drafts/wrong",{target_account_id:"other",character_version:2,text:valid.drafts[0].text,provenance:{batchId:id}});
 const receipt=await getLightweightWriterPacket(id,store);
 assert.deepEqual(receipt.verifiedDraftIds,["one"]);
 assert.deepEqual(receipt.unverifiedDraftIds,["missing","wrong"]);
 // The explicit manual claim uses exactly the same transaction, limits, replay and readback.
 const manualVerify=async()=>({runId:manualRunId,expiresAt});
 docs.set("buzz_fallback_packets/"+id,{...row,status:"completed"});
 await assert.rejects(stageLightweightWriter(valid,store,manualVerify),/duplicate/);
 const manualInput={...valid,drafts:[{text:"A distinct manual replenishment post."}]};
 // A full old five-draft buffer must no longer block valid replenishment.
 for(let i=0;i<5;i++)docs.set("drafts/stock"+i,{target_account_id:accountId,character_version:2,status:"draft",text:"Stock "+i});
 const manualStage=await stageLightweightWriter(manualInput,store,manualVerify);
 assert.equal(manualStage.packetId,manualId);
 assert.equal(docs.get("buzz_fallback_packets/"+manualId).writerExecutionMode,"manual-owner-request");
 assert.equal((await stageLightweightWriter(manualInput,store,manualVerify)).replayed,true);
 assert.equal((await getLightweightWriterPacket(manualId,store)).verifiedDraftIds.length,0);
 await assert.rejects(stageLightweightWriter({...manualInput,drafts:[{text:"A different manual post."}]},store,manualVerify),/different input/);
 // Same-day new claim is allowed, but pending packets and actual stock still gate it.
 const repeatVerify=async()=>({runId:repeatRunId,expiresAt});
 const repeatInput={...valid,drafts:[{text:"Another original same-day replenishment."}]};
 await assert.rejects(stageLightweightWriter(repeatInput,store,repeatVerify),/unresolved/);
 docs.get("buzz_fallback_packets/"+manualId).status="completed";
 for(let i=5;i<15;i++)docs.set("drafts/stock"+i,{target_account_id:accountId,character_version:2,status:"draft",text:"Stock "+i});
 await assert.rejects(stageLightweightWriter(repeatInput,store,repeatVerify),/inventory gap/);
 docs.get("drafts/stock0").status="published";
 await assert.rejects(stageLightweightWriter({...repeatInput,drafts:[{text:"Original A."},{text:"Original B."}]},store,repeatVerify),/inventory gap/);
 assert.deepEqual(await verifyWriterGrant(grant,async()=>Response.json({authorized:true,runId:repeatRunId,expiresAt}),now),{runId:repeatRunId,expiresAt});
 assert.equal((await stageLightweightWriter(repeatInput,store,repeatVerify)).packetId,repeatId);
 assert.equal(docs.get("buzz_fallback_packets/"+repeatId).writerExecutionMode,"manual-owner-request");
 assert.equal((await stageLightweightWriter(repeatInput,store,repeatVerify)).replayed,true);
 assert.equal((await getLightweightWriterPacket(repeatId,store)).stagedCount,1);
 console.log("Lightweight Writer ingress: active grant, caps, current account, pending, replay, exact draft readback.");
}
main().catch(e=>{console.error(e);process.exitCode=1;});

import { D1PublisherError } from "../src/lib/services/d1-runtime-client";
import { isRelayReadBudgetRejected } from "../src/lib/relay-budget-boundary";
assert.equal(isRelayReadBudgetRejected(new D1PublisherError(429,"data_read_budget_exhausted")),true);
for(const error of [new D1PublisherError(429,"other"),new D1PublisherError(503,"data_read_budget_exhausted"),new Error("data_read_budget_exhausted"),new D1PublisherError(409,"conflict")])assert.equal(isRelayReadBudgetRejected(error),false);


import { D1Store } from "../src/lib/d1/firestore-compat";
import { isWriterPriority } from "../workers/d1-operational-shadow/writer-budget-priority.mjs";
import { isBudgeted, estimateReadReservation, DAILY_LIMIT, GENERAL_LIMIT, WRITER_STAGE_RESERVE_ROWS } from "../workers/d1-operational-shadow/read-budget.mjs";

// Integration regression: the actual writer and D1 adapter must emit request
// shapes eligible for protected headroom. The existing endpoint/ledger tests
// independently exercise reservation and settlement SQL. No live credentials.
async function verifyWriterWireAdmission(initialCharge:number, shouldStage:boolean) {
  const time = "2026-12-12T12:00:00.000Z";
  const accountRow = {id:accountId,revision:"account-r1",created_at:time,updated_at:time,
    payload_json:JSON.stringify({platform:"threads",autoPostEnabled:true,character_version:2,minPostLength:5,maxPostLength:100})};
  let charge=initialCharge;
  let row: {id:string;revision:string;created_at:string;updated_at:string;payload_json:string}|null=null;
  const requests:string[]=[];
  const budgeted:string[]=[];
  const store=new D1Store(async <T>(operation:string,raw?:unknown)=>{
    // Real transport JSON.stringify omits undefined and encodes the actual
    // filters/mutations produced by D1Store, not a hand-written wire body.
    const body=JSON.parse(JSON.stringify(raw??{}));
    requests.push(operation);
    if((operation==="query"||operation==="commit")&&isBudgeted("source",operation,body.collectionPath)){
      budgeted.push(operation);
      const priority=isWriterPriority("source",operation,body);
      assert.equal(priority,true,"Writer lost protected admission: "+operation);
      if(charge+estimateReadReservation("source",operation,body,priority)>DAILY_LIMIT)throw new D1PublisherError(429,"data_read_budget_exhausted");
      // Known cheap results settle at the existing minimum charge.
      charge+=200;
    }
    if(operation==="get"){
      return {generation:0,row:body.collectionPath==="accounts"?accountRow:
        body.collectionPath==="buzz_fallback_packets"?row:null} as T;
    }
    if(operation==="query"){
      if(body.collectionPath==="drafts")return {generation:0,rows:[],order:["__name__"]} as T;
      assert.equal(body.collectionPath,"buzz_fallback_packets");
      return {generation:0,rows:[],order:["__name__"]} as T;
    }
    if(operation==="status")return {control:{mode:"active",epoch:2}} as T;
    if(operation==="commit"){
      const m=body.mutations[0];
      assert.equal(body.mutations.length,1);
      assert.equal(m.id,id);
      assert.equal(m.expectedRevision,null);
      row={id:m.id,revision:body.id,created_at:m.createdAt,updated_at:time,payload_json:m.payload};
      return {ok:true,updatedAt:time} as T;
    }
    throw Error("unexpected transport operation: "+operation);
  });
  const stage=()=>stageLightweightWriter(valid,store as unknown as typeof adminDb,async()=>({runId,expiresAt:Math.floor(Date.now()/1000)+240}));
  if(shouldStage){
    const receipt=await stage();
    assert.equal(receipt.status,"ready_for_harness");
    assert.deepEqual(budgeted,["query","query","commit"]);
    assert.ok(row,"successful commit must persist the packet");
    const readback=await getLightweightWriterPacket(id,store as unknown as typeof adminDb);
    assert.equal(readback.found,true);
    assert.equal(readback.status,"ready_for_harness");
    assert.equal(readback.stagedCount,1);
    assert.equal(charge,initialCharge+600);
  }else{
    await assert.rejects(stage,(e:unknown)=>e instanceof D1PublisherError&&e.status===429);
    assert.equal(row,null);
    assert.ok(!requests.includes("commit"),"blocked staging must not write a packet");
    assert.equal(budgeted.length,initialCharge===DAILY_LIMIT-WRITER_STAGE_RESERVE_ROWS?2:1);
  }
}
async function verifyWriterWireAdmissions(){
  await verifyWriterWireAdmission(GENERAL_LIMIT,true);
  // A single reservation can fit at this boundary, but the second cannot.
  // Never claim that writerCanAdmit alone guarantees an entire stage.
  await verifyWriterWireAdmission(DAILY_LIMIT-WRITER_STAGE_RESERVE_ROWS,false);
  await verifyWriterWireAdmission(DAILY_LIMIT,false);
  console.log("Writer wire integration: protected queries and commit, packet readback, exhausted and partial-headroom failures passed.");
}
void verifyWriterWireAdmissions().catch(e=>{console.error(e);process.exitCode=1;});
