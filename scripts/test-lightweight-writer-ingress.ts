import assert from "node:assert/strict";
import { writerPacketId,verifyWriterGrant,assertWriterRunCapacity,stageLightweightWriter,getLightweightWriterPacket } from "../src/lib/services/lightweight-writer-ingress";
import { adminDb } from "../src/lib/firebase/admin";
const runId="tweets-draft-replenishment--20261212--2030", accountId="threads_test";
const grant="abcdefghijklmno.pqrstuvwxyz";
const valid={writerGrant:grant,accountId,characterVersion:2,drafts:[{text:"A normal original post."}]};
const id=writerPacketId(runId,accountId);
assert.equal(id,"lw-20261212-2030-threads_test");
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
 console.log("Lightweight Writer ingress: active grant, caps, current account, pending, replay, exact draft readback.");
}
main().catch(e=>{console.error(e);process.exitCode=1;});

import { D1PublisherError } from "../src/lib/services/d1-runtime-client";
import { isRelayReadBudgetRejected } from "../src/lib/relay-budget-boundary";
assert.equal(isRelayReadBudgetRejected(new D1PublisherError(429,"data_read_budget_exhausted")),true);
for(const error of [new D1PublisherError(429,"other"),new D1PublisherError(503,"data_read_budget_exhausted"),new Error("data_read_budget_exhausted"),new D1PublisherError(409,"conflict")])assert.equal(isRelayReadBudgetRejected(error),false);
