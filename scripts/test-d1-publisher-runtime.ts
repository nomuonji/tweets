import assert from "node:assert/strict";
import axios from "axios";
import { DateTime } from "luxon";
import { sealCredential,openCredential } from "@/lib/services/d1-credential-box";

async function testPublisherStateViews(){
  const {publisherEndpoint}=await import("../workers/d1-operational-shadow/publisher.mjs");
  const control={mode:"active",epoch:41,source_fence_verified:1};
  const source={generation:7,open_mutations:2};
  const modeSql="SELECT mode,epoch,source_fence_verified FROM publisher_control WHERE id=1";
  const sourceSql="SELECT generation,(SELECT count(*) FROM publisher_source_mutations WHERE closed_at_ms IS NULL) AS open_mutations FROM publisher_source_clock";
  const reads:string[]=[];
  let fail=false;
  const db={prepare(sql:string){
    reads.push(sql);
    return {bind(){return {async first(){
      if(fail)throw Error("fixture unavailable");
      if(sql===modeSql)return control;
      if(sql===sourceSql)return source;
      throw Error("unexpected SQL");
    }};}};
  }};
  const request=(query:string,role="scheduler")=>publisherEndpoint(new Request("https://fixture.invalid/v1/publisher/state"+query),db,role);
  for(const query of ["","?view=unknown","?view=control&x=1","?view=control&view=control","?view=%63ontrol"]){
    reads.length=0;
    const r=await request(query);
    assert.equal(r.status,200);assert.deepEqual(await r.json(),{control,source});
    assert.deepEqual(reads,[modeSql,sourceSql]);
  }
  for(const [mode,epoch,fence] of [["active",41,1],["shadow",42,0],["active",43,0]] as const){
    Object.assign(control,{mode,epoch,source_fence_verified:fence});reads.length=0;
    const r=await request("?view=control");
    assert.equal(r.status,200);assert.deepEqual(await r.json(),{control});
    assert.equal(r.headers.get("Cache-Control"),"no-store, private");
    assert.deepEqual(reads,[modeSql]);
  }
  for(const role of ["source","refresh","validation","unknown"]){
    reads.length=0;
    const r=await request("?view=control",role);
    assert.equal(r.status,403);assert.deepEqual(await r.json(),{error:"forbidden"});
    assert.deepEqual(reads,[]);
  }
  fail=true;reads.length=0;
  const unavailable=await request("?view=control");
  assert.equal(unavailable.status,503);assert.deepEqual(await unavailable.json(),{error:"publisher_store_unavailable"});
  assert.deepEqual(reads,[modeSql]);
  console.log("Publisher control-only state avoids unused source scan; full state and authorization unchanged.");
}

async function main(){
  await testPublisherStateViews();
  // Invalid Firebase JSON intentionally proves the publisher core never imports
  // the Firebase admin module. This is a fixture, not a real secret.
  process.env.FIREBASE_SERVICE_ACCOUNT="invalid-fixture-only";
  process.env.ACTIONS_ID_TOKEN_REQUEST_URL="https://oidc.invalid/token";
  process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN="fixture";
  process.env.TIMEZONE="Asia/Tokyo";
  process.env.THREADS_RECONCILIATION_INTERVAL_MS="0";
  const {executeD1Schedules,runD1PublisherCycle}=await import("@/lib/services/d1-publisher-service");
  const id="threads_test";
  const token={access_token:"fixture-token",user_id:"fixture-user",expires_at:new Date(Date.now()+7*86400000).toISOString()};
  const box=sealCredential(id,token);
  assert.deepEqual(openCredential(id,box),token);
  assert.throws(()=>openCredential("another-account",box));
  const slot=DateTime.now().setZone("Asia/Tokyo").minus({minutes:1}).startOf("minute");
  const draft={id:"draft-1",target_account_id:id,target_platform:"threads",character_version:2,text:"fixture post",hashtags:[],created_at:slot.toISO()};
  const account={id,account:{id,platform:"threads",handle:"test",character_version:2,postSchedule:[slot.toFormat("HH:mm")]},credential_box:box,character_version:2,last_slot_ms:null,enabled:1,dirty:0};
  const claim={id:"attempt-1",account_id:id,draft_id:draft.id,draft,slot_ms:slot.toMillis(),phase:"claimed",started_at_ms:Date.now(),lease_until_ms:Date.now()+100000};
  const originalFetch=globalThis.fetch,originalPost=axios.post,originalGet=axios.get;
  let checkpoints:string[]=[],finalized=0,sends=0,claims=0;
  let failFinalize=false,dirty=false,shadow=false,unresolved=false;
  let skipAccepted=true,skipCalls=0;
  const routes:string[]=[];
  let stateFailure=false,stateFence=1;
  try{
    globalThis.fetch=(async (input:RequestInfo|URL,init?:RequestInit)=>{
      const url=new URL(String(input));
      if(url.hostname==="oidc.invalid")return Response.json({value:"fixture-oidc"});
      const path=url.pathname.split("/").pop();
      const body=init?.body?JSON.parse(String(init.body)):{};
      routes.push(path??"");
      if(path==="state"){
        assert.equal(url.search,"?view=control");
        return stateFailure?Response.json({error:"unavailable"},{status:503}):Response.json({control:{mode:shadow?"shadow":"active",epoch:1,source_fence_verified:stateFence}});
      }
      if(path==="accounts")return Response.json({control:{mode:shadow?"shadow":"active",epoch:1,source_fence_verified:1},items:[{...account,dirty:dirty?1:0}]});
      if(path==="unresolved")return Response.json({items:unresolved?[{...claim,phase:"ambiguous",lease_until_ms:Date.now()-1}]:[]});
      if(path==="claim"){claims++;return Response.json({claim});}
      if(path==="skip"){skipCalls++;return Response.json({ok:skipAccepted});}
      if(path==="checkpoint"){checkpoints.push(body.phase);return Response.json({ok:true});}
      if(path==="finalize"){
        if(failFinalize)return Response.json({error:"publisher_store_unavailable"},{status:503});
        assert.equal(body.post.source_draft_id,draft.id);assert.equal(body.post.text,draft.text);finalized++;
        return Response.json({ok:true});
      }
      throw Error("Unexpected request "+path);
    }) as typeof fetch;
    axios.get=(async (url:string)=>url.includes("container-fixture")?{data:{status:"FINISHED"}}:{data:{data:[]}}) as typeof axios.get;
    axios.post=(async (url:string)=>{
      if(url.endsWith("/threads_publish")){assert.equal(checkpoints[checkpoints.length-1],"publishing");sends++;return {data:{id:"post-fixture"}};}
      return {data:{id:"container-fixture"}};
    }) as typeof axios.post;
    const ok=await executeD1Schedules();assert.equal(ok.publishedCount,1);assert.equal(sends,1);assert.equal(finalized,1);
    failFinalize=true;const failed=await executeD1Schedules();assert.equal(failed.publishedCount,0);assert.equal(sends,2);assert.equal(checkpoints[checkpoints.length-1],"ambiguous");
    unresolved=true;const ambiguous=await executeD1Schedules();assert.deepEqual(ambiguous.lockedAccountIds,[id]);assert.equal(sends,2);assert.equal(claims,2);
    dirty=true;const held=await executeD1Schedules();assert.deepEqual(held.lockedAccountIds,[id]);assert.equal(sends,2);
    shadow=true;await assert.rejects(()=>executeD1Schedules(),/not active/);
    // Real scheduler takes the stale branch; HTTP success alone does not
    // prove the cursor was advanced. Neither outcome may send a post.
    shadow=false;dirty=false;unresolved=false;
    const stale=DateTime.now().setZone("Asia/Tokyo").minus({hours:7}).startOf("minute");
    account.account.postSchedule=[stale.toFormat("HH:mm")];
    const accepted=await executeD1Schedules();
    assert.equal(accepted.staleSkippedCount,1);
    assert.deepEqual(accepted.failedAccountIds,[]);
    skipAccepted=false;
    const rejected=await executeD1Schedules();
    assert.equal(rejected.staleSkippedCount,0);
    assert.deepEqual(rejected.failedAccountIds,[id]);
    assert.equal(skipCalls,2);
    assert.equal(claims,2);
    assert.equal(sends,2);
    // Invoke the actual production cycle. Inactive/unknown ownership or old
    // cutover flags must never reach even a claim, let alone a platform send.
    routes.length=0;
    await assert.rejects(()=>runD1PublisherCycle(["--activate"]),/handover retired/);
    await assert.rejects(()=>runD1PublisherCycle(["--shadow"]),/handover retired/);
    assert.deepEqual(routes,[]);
    shadow=true;
    await assert.rejects(()=>runD1PublisherCycle(),/not active/);
    assert.deepEqual(routes,["state"]);
    routes.length=0;shadow=false;stateFence=0;
    await assert.rejects(()=>runD1PublisherCycle(),/not active/);
    assert.deepEqual(routes,["state"]);
    routes.length=0;stateFence=1;stateFailure=true;
    await assert.rejects(()=>runD1PublisherCycle(),/unavailable/);
    assert.deepEqual(routes,["state"]);
    routes.length=0;stateFailure=false;
    account.account.postSchedule=[];
    assert.equal(await runD1PublisherCycle(),0);
    assert.deepEqual(routes,["state","accounts","unresolved","accounts"]);
    assert.equal(sends,2);
    const {publishExistingDraft}=await import("@/lib/services/scheduler-service");
    await assert.rejects(()=>publishExistingDraft("fixture","fixture"),/locked/);
    assert.deepEqual(routes,["state","accounts","unresolved","accounts"]);
    console.log("Single D1 production cycle: legacy flags/inactive/unreachable fail closed, normal cycle only D1, manual lock retained.");
    console.log("D1 stale-slot receipt regression passed.");
    console.log("D1 publisher synthetic regression: independent of Firebase, durable pre-send checkpoint, receipt failure, no ambiguous retry, dirty account, inactive authority, encrypted account binding.");
  }finally{globalThis.fetch=originalFetch;axios.post=originalPost;axios.get=originalGet;}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
