import assert from "node:assert/strict";
import {FieldValue,Timestamp,GeoPoint,FieldPath} from "firebase-admin/firestore";
import {D1Store,D1Conflict} from "@/lib/d1/firestore-compat";
import {encodeValue,decodeValue,decodeDocument,encodeAccountDocument,setDocument,updateDocument} from "@/lib/d1/document-codec";
async function main(){
  const source={s:"原文",t:new Timestamp(1700000000,123456789),geo:new GeoPoint(1,2),bytes:Buffer.from([1,2]),arr:[null,true],__tweets_d1_type:"user key"};
  const decoded=decodeValue(encodeValue(source),p=>p);assert.deepEqual(decoded,source);
  const merged=setDocument({nested:{a:1,b:2},n:2,arr:["a"]},{nested:{b:3},n:FieldValue.increment(2),arr:FieldValue.arrayUnion("a","b")},true);
  assert.deepEqual(merged,{nested:{a:1,b:3},n:4,arr:["a","b"]});
  assert.deepEqual(updateDocument(merged,{"nested.a":FieldValue.delete(),arr:FieldValue.arrayRemove("a")}),{nested:{b:3},n:4,arr:["b"]});
  const rows=new Map<string,{id:string;payload_json:string;revision:string;created_at:string;updated_at:string}>();
  let generation=0;const now="2026-12-11T00:00:00.000Z";let conflictOnce=false,callbacks=0;
  const store=new D1Store(async <T>(path:string,body?:unknown)=>{
    const b=body as {collectionPath?:string;id?:string;limit?:number;offset?:number;checks?:{collections:{path:string;generation:number}[]};mutations?:{path:string;id:string;op:string;payload?:string;createdAt?:string}[]};
    if(path==="status")return {control:{mode:"active",epoch:1}} as T;
    if(path==="get")return {generation,row:rows.get(b.collectionPath+"/"+b.id)??null} as T;
    if(path==="query")return {generation,rows:Array.from(rows.values()).slice(b.offset??0,(b.offset??0)+(b.limit??200)),order:["__name__"]} as T;
    if(path==="commit"){
      if(conflictOnce){conflictOnce=false;generation++;throw new D1Conflict();}
      for(const c of b.checks!.collections)if(c.generation!==generation)throw new D1Conflict();
      for(const m of b.mutations!){const key=m.path+"/"+m.id;if(m.op==="delete")rows.delete(key);else rows.set(key,{id:m.id,payload_json:m.payload!,revision:b.id!,created_at:m.createdAt!,updated_at:now});generation++;}
      return {ok:true,updatedAt:now} as T;
    }
    throw Error("Unexpected route");
  });
  const r=store.collection("test").doc("a");await r.create({count:1});assert.equal((await r.get()).get("count"),1);
  conflictOnce=true;
  await store.runTransaction(async tx=>{callbacks++;const d=await tx.get(r);if(!("data" in d))throw Error("expected document");tx.update(r,{count:Number(d.data()?.count)+1});});
  assert.equal(callbacks,2);assert.equal((await r.get()).get("count"),2);
  assert.deepEqual(store.collection("test").where(FieldPath.documentId(),"==","a").spec.filters,[{field:"__name__",op:"==",value:"a"}]);
  const batch=store.batch();batch.set(r,{count:FieldValue.increment(3)},{merge:true});batch.update(r,{extra:"ok"});await batch.commit();
  assert.deepEqual((await r.get()).data(),{count:5,extra:"ok"});
  await r.delete();assert.equal((await r.get()).exists,false);
  // More than two pages, with an explicit initial offset. The cursor must
  // use raw IDs even when field projection excludes all order fields.
  const pages:{after?:unknown[];offset?:number;limit?:number}[]=[];
  const fixtures=Array.from({length:641},(_,i)=>({id:String(i).padStart(4,"0"),payload_json:JSON.stringify({value:i}),revision:"r",created_at:now,updated_at:now}));
  let changed=false;
  const scan=new D1Store(async <T>(route:string,body?:unknown)=>{
    assert.equal(route,"query");
    const b=body as {after?:string[];offset?:number;limit:number;orders:{field:string;direction:string}[];expectedGeneration?:number};
    pages.push(b);
    const desc=b.orders[0]?.direction==="desc";
    let rows=desc?fixtures.slice().reverse():fixtures.slice();
    if(b.after?.length)rows=rows.filter(x=>desc?x.id<b.after![0]:x.id>b.after![0]);
    return {generation:changed&&pages.length>1?2:1,rows:rows.slice(b.offset??0,(b.offset??0)+b.limit),order:["__name__"]} as T;
  });
  const asc=await scan.collection("test").offset(7).limit(410).select("value").get();
  assert.deepEqual(asc.docs.map(x=>x.id),fixtures.slice(7,417).map(x=>x.id));
  assert.deepEqual(pages.map(p=>[p.offset,p.after??null]),[[7,null],[0,["0206"]],[0,["0406"]]]);
  pages.length=0;
  const desc=await scan.collection("test").orderBy(FieldPath.documentId(),"desc").startAfter("0630").limit(420).get();
  assert.deepEqual(desc.docs.map(x=>x.id),fixtures.slice(210,630).reverse().map(x=>x.id));
  assert.equal(pages[1].offset,0);
  pages.length=0;changed=true;
  await assert.rejects(()=>scan.collection("test").get(),D1Conflict);
  const oldSecret=process.env.FIREBASE_SERVICE_ACCOUNT;
  process.env.FIREBASE_SERVICE_ACCOUNT="synthetic-test-key-only";
  try{
    const account={platform:"threads",handle:"test",token_meta:{access_token:"synthetic-token",user_id:"123"},credentials:{private:"synthetic-secret"}};
    const encoded=JSON.stringify(encodeAccountDocument(account,"accounts/test","revision1"));
    assert.equal(encoded.includes("synthetic-token"),false);assert.equal(encoded.includes("synthetic-secret"),false);
    const restored=decodeDocument(encoded,"accounts/test","revision1",p=>p);
    assert.deepEqual(restored,account);
    assert.throws(()=>decodeDocument(encoded,"accounts/test","revision2",p=>p));
    process.env.FIREBASE_SERVICE_ACCOUNT="wrong-key";
    assert.throws(()=>decodeDocument(encoded,"accounts/test","revision1",p=>p),/authentication failed/);
    assert.deepEqual(decodeDocument(encoded,"accounts/test","revision1",p=>p,false),{platform:"threads",handle:"test"});
    rows.set("accounts/test",{id:"test",payload_json:encoded,revision:"revision1",created_at:now,updated_at:now});
    const snap=await store.doc("accounts/test").get();
    assert.deepEqual(snap.dataWithoutCredentials(),{platform:"threads",handle:"test"});
    assert.throws(()=>snap.data(),/authentication failed/);
    await assert.rejects(()=>new D1Store(async <T>()=>({generation:0,row:null} as T)).doc("test/a").get().then(x=>x.dataWithoutCredentials()));

    const json=JSON.stringify({private_key:"synthetic",client_email:"synthetic@example.invalid"});
    process.env.FIREBASE_SERVICE_ACCOUNT=Buffer.from(json).toString("base64");
    const base64Envelope=JSON.stringify(encodeAccountDocument(account,"accounts/test","revision3"));
    process.env.FIREBASE_SERVICE_ACCOUNT=JSON.stringify(JSON.parse(json),null,2);
    assert.deepEqual(decodeDocument(base64Envelope,"accounts/test","revision3",p=>p),account);
    process.env.FIREBASE_SERVICE_ACCOUNT="invalid-fixture-only";
    process.env.TWEETS_D1_RUNTIME="0";
    const runtime=await import("@/lib/firebase/admin");
    assert.equal(runtime.usesD1Runtime,true);
    assert(runtime.adminDb instanceof D1Store);
    // Run the real sync writer through the real D1 adapter and inspect the
    // committed JSON, including a lost CAS. No remote database calls.
    const {upsertPost}=await import("@/lib/services/firestore.server");
    const live=runtime.adminDb as unknown as D1Store;
    const savedTransport=live.transport;
    let pointReads=0;
    try{
      Object.defineProperty(live,"transport",{value:async <T>(route:string,body?:unknown)=>{
        if(route==="get")pointReads++;
        return store.transport<T>(route,body);
      },configurable:true});
      const created="2026-12-08T00:00:00.000Z";
      const snapshot=(captured_at:string,impressions:number)=>({captured_at,age_hours:72,exposure_metric:"views" as const,metrics:{impressions,likes:0,replies:0,reposts_or_rethreads:0}});
      const first=snapshot(now,0),later=snapshot("2026-12-11T01:00:00.000Z",100);
      const post={id:"checkpoint-fixture",account_id:"a",platform:"threads",platform_post_id:"fixture",text:"first",created_at:created,media_type:"text",has_url:false,metrics:first.metrics,score:0,fetched_at:now} as import("@/lib/types").PostDoc;
      const ref=store.doc("posts/"+post.id);
      await upsertPost({...post,performance_snapshots:{"72h":first}});
      assert.equal(pointReads,1,"new checkpoint uses one point read");
      await upsertPost({...post,text:"synced",performance_snapshots:{"72h":later}});
      assert.equal(pointReads,2,"existing checkpoint uses one point read");
      assert.deepEqual((await ref.get()).get("performance_snapshots.72h"),first);
      assert.equal((await ref.get()).get("text"),"synced");
      await ref.update({"performance_snapshots.72h":{...first,captured_at:"invalid",obsolete:true}});
      conflictOnce=true;
      await assert.rejects(()=>upsertPost({...post,performance_snapshots:{"72h":later}}),D1Conflict);
      assert.equal(pointReads,3,"CAS conflict does not retry");
      assert.equal((await ref.get()).get("performance_snapshots.72h.captured_at"),"invalid");
      await upsertPost({...post,performance_snapshots:{"72h":later}});
      assert.equal(pointReads,4);
      assert.deepEqual((await ref.get()).get("performance_snapshots.72h"),later,"replace whole invalid checkpoint, no obsolete field");
      console.log("Real sync writer/D1 adapter checkpoint preservation and CAS regression passed.");
    }finally{Object.defineProperty(live,"transport",{value:savedTransport,configurable:true});}

  }finally{if(oldSecret===undefined)delete process.env.FIREBASE_SERVICE_ACCOUNT;else process.env.FIREBASE_SERVICE_ACCOUNT=oldSecret;}
  console.log("D1 document adapter regressions: typed values, field transforms, transaction retry, batch and document ID.");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
