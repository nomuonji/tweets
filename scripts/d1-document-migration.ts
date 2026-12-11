import { createHash, createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";
import { FieldPath, Timestamp, GeoPoint, DocumentReference } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import { d1Request, D1PublisherError } from "@/lib/services/d1-runtime-client";
const RUN="github-"+(process.env.GITHUB_RUN_ID??"manual")+"-"+(process.env.GITHUB_RUN_ATTEMPT??"1");
const MAX_DOCS=Math.min(3500,Math.max(1,Number(process.env.D1_MIGRATION_MAX_DOCS??3500)));
// Reserve the other 1500 units for metadata enumeration and count probes.
// This is a conservative request/read estimate, not provider billing telemetry.
let sourceUnits=0;
const MAX_SOURCE_UNITS=5000;
function charge(n:number){if(!Number.isSafeInteger(n)||n<0||sourceUnits+n>MAX_SOURCE_UNITS)throw Error("source_read_budget_exhausted");sourceUnits+=n;}
const MAX_BYTES=Number(process.env.D1_MIGRATION_MAX_BYTES??100000000);
const MAX_MS=Math.min(35,Math.max(1,Number(process.env.D1_MIGRATION_MAX_MINUTES??30)))*60000;
let stage="begin",activeCollection="",runOpened=false;
const safeError=(error:unknown)=>((error as {code?:unknown})?.code===8||/RESOURCE_EXHAUSTED|Quota exceeded/i.test(error instanceof Error?error.message:""))?"firestore_quota_exhausted":error instanceof D1PublisherError?`http_${error.status}_${/^[a-z0-9_]{1,80}$/.test(error.kind)?error.kind:"other"}`:error instanceof Error&&/^[a-z_]{1,80}$/.test(error.message)?error.message:error instanceof Error&&["AbortError","TimeoutError","TypeError"].includes(error.name)?error.name:"source_or_transport_error";
const started=Date.now();
const tag="__tweets_d1_type";
const hash=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
function rev(t:FirebaseFirestore.Timestamp|undefined){
  if(!t)throw Error("source_timestamp_missing");
  return new Date(t.seconds*1000).toISOString().slice(0,19)+"."+String(t.nanoseconds).padStart(9,"0")+"Z";
}
function encode(value:unknown):unknown{
  if(value===null||typeof value==="string"||typeof value==="boolean")return value;
  if(typeof value==="number")return Number.isFinite(value)?value:{[tag]:"number",value:String(value)};
  if(typeof value==="bigint")return {[tag]:"bigint",value:value.toString()};
  if(value instanceof Timestamp)return {[tag]:"timestamp",seconds:value.seconds,nanoseconds:value.nanoseconds};
  if(value instanceof GeoPoint)return {[tag]:"geopoint",latitude:value.latitude,longitude:value.longitude};
  if(value instanceof DocumentReference)return {[tag]:"reference",path:value.path};
  if(value instanceof Date)return {[tag]:"date",value:value.toISOString()};
  if(Buffer.isBuffer(value)||value instanceof Uint8Array)return {[tag]:"bytes",value:Buffer.from(value).toString("base64")};
  if(Array.isArray(value))return value.map(encode);
  if(value&&typeof value==="object"){
    if(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)throw Error("unsupported_source_value");
    const v=value as Record<string,unknown>;
    if(Object.hasOwn(v,tag))return {[tag]:"map",entries:Object.keys(v).sort().map(k=>[k,encode(v[k])])};
    return Object.fromEntries(Object.keys(v).sort().map(k=>[k,encode(v[k])]));
  }
  throw Error("unsupported_source_value");
}
// Encrypt credential-bearing account fields using the existing scheduler key
// inside the authorized runner. Deterministic salt/nonce are derived from the
// full exact plaintext + path + source revision, so identical reruns are stable.
// The key is separated from publication envelopes and nonce never repeats for
// different plaintext under the same key.
function protectedAccount(path:string,data:Record<string,unknown>,revision:string){
  const {token_meta,credentials,...rest}=data;
  if(token_meta===undefined&&credentials===undefined)return data;
  const secret=process.env.FIREBASE_SERVICE_ACCOUNT;
  if(!secret)throw Error("migration_encryption_key_missing");
  const plain=JSON.stringify(encode({...(token_meta===undefined?{}:{token_meta}),...(credentials===undefined?{}:{credentials})}));
  const scope="tweets-d1-document-account-v1";
  const digest=createHash("sha256").update(path+"\0"+revision+"\0"+plain).digest();
  const key=Buffer.from(hkdfSync("sha256",Buffer.from(secret),digest,scope,32));
  const iv=createHash("sha256").update(scope).update(digest).digest().subarray(0,12);
  const cipher=createCipheriv("aes-256-gcm",key,iv);
  cipher.setAAD(Buffer.from(path+"\0"+revision));
  const body=Buffer.concat([cipher.update(plain,"utf8"),cipher.final()]);
  const auth=cipher.getAuthTag();
  // Verify lossless encryption before admission; no raw token leaves this runner.
  const decipher=createDecipheriv("aes-256-gcm",key,iv);decipher.setAAD(Buffer.from(path+"\0"+revision));decipher.setAuthTag(auth);
  if(Buffer.concat([decipher.update(body),decipher.final()]).toString("utf8")!==plain)throw Error("envelope_verification_failed");
  return {...rest,__d1_account_credentials:{version:1,salt:digest.toString("base64url"),iv:iv.toString("base64url"),tag:auth.toString("base64url"),ciphertext:body.toString("base64url")}};
}
type Row={id:string;payload:string;hash:string;updated:string;created:string};
let total=0,bytes=0,collections=0;
let complete=true,reason:string|null=null;
async function submit(collection:string,rows:Row[]){
  if(!rows.length)return;
  const pageId=hash(JSON.stringify(rows.map(r=>[r.id,r.updated,r.hash])));
  for(let attempt=0;attempt<3;attempt++){
    try{
      const r=await d1Request<{ok:boolean;verified:number}>("migration/page",{runId:RUN,collection,pageId,rows});
      if(!r.ok||r.verified!==rows.length)throw Error("readback_mismatch");
      return;
    }catch(error){
      const transient=error instanceof D1PublisherError?[500,502,503,504].includes(error.status):error instanceof Error&&["AbortError","TimeoutError","TypeError"].includes(error.name);
      if(!transient||attempt===2)throw error;
      console.warn(JSON.stringify({collection,stage:"page_retry",attempt:attempt+1,error:safeError(error)}));
      await new Promise(r=>setTimeout(r,1000*(attempt+1)));
    }
  }
}
async function main(){
  const live=await d1Request<{control:{mode:string}}>("data/status");
  if(live.control.mode==="active"){console.log("D1 baseline is frozen; post-cutover reconciliation must use a separate staging path.");return;}
  const reservation=await d1Request<{granted:boolean;quotaDay:string;reservedReads:number}>("migration/reserve-read-budget",{runId:RUN});
  if(!reservation.granted){console.log(JSON.stringify({operation:"migration_skipped",reason:"daily_read_budget_reserved",quotaDay:reservation.quotaDay}));return;}
  await d1Request("migration/begin",{runId:RUN});runOpened=true;
  charge(1);const root=await adminDb.listCollections();
  const knownParents=new Set(["accounts","strategy_preparation","operator_contexts","products","owned_content_sources","owned_content_items","buzz_harness_runs"]);
  const pending=root.slice();
  // Discover nested paths even for already-copied parents, including missing
  // parent documents returned by listDocuments. No document payload is logged.
  for(const c of root.filter(c=>knownParents.has(c.id))){
    // Bound metadata discovery instead of enumerating unbounded parent refs.
    charge(1);const parentCount=(await c.count().get()).data().count;
    if(parentCount>700||sourceUnits+parentCount*2+1>MAX_SOURCE_UNITS)throw Error("nested_discovery_budget_requires_cursor");
    charge(parentCount+1);const refs=await c.listDocuments();
    for(const ref of refs){charge(1);pending.push(...await ref.listCollections());}
  }
  const priority=["accounts","drafts","buzz_fallback_packets","buzz_harness_runs","external_posts","external_post_observations","posts"];
  const rank=(c:FirebaseFirestore.CollectionReference)=>{const i=priority.indexOf(c.path);return i<0?(c.path.includes("/")?6.5:7):i;};
  pending.sort((a,b)=>rank(a)-rank(b)||a.path.localeCompare(b.path));
  const {items}=await d1Request<{items:{collection_path:string;count:number;last_id:string}[]}>("migration/coverage");
  const coverage=new Map(items.map(x=>[x.collection_path,x]));
  const statusRows:{path:string;source:number;copied:number;complete:boolean}[]=[];
  for(const c of pending){
    activeCollection=c.path;stage="source_count";
    if(total>=MAX_DOCS||bytes>=MAX_BYTES||Date.now()-started>MAX_MS){complete=false;reason="bounded_run_budget";break;}
    charge(10);const sourceCount=(await c.count().get()).data().count;
    const prior=coverage.get(c.path);
    let cursor:string|undefined,base=0;
    if(prior?.last_id){
      // Resume only a verified prefix with matching source membership count.
      charge(10);const prefix=(await c.where(FieldPath.documentId(),"<=",prior.last_id).count().get()).data().count;
      if(prefix===prior.count){cursor=prior.last_id;base=prefix;}
      else console.log(JSON.stringify({collection:c.path,reason:"prefix_membership_changed_recheck",sourcePrefix:prefix,d1Prefix:prior.count}));
    }
    if(base===sourceCount){
      statusRows.push({path:c.path,source:sourceCount,copied:base,complete:true});
      continue;
    }
    let count=0,exhausted=false;
    for(;;){
      const pageLimit=Math.min(50,MAX_DOCS-total-count,MAX_SOURCE_UNITS-sourceUnits-10);
      if(pageLimit<=0||Date.now()-started>MAX_MS||bytes>=MAX_BYTES){complete=false;reason="bounded_run_budget";break;}
      let query=c.orderBy(FieldPath.documentId()).limit(pageLimit);
      if(cursor)query=query.startAfter(cursor);
      stage="source_read";charge(pageLimit);const snap=await query.get();
      stage="encode_and_copy";
      if(!snap.size){exhausted=true;break;}
      let rows:Row[]=[],pageBytes=0;
      for(const doc of snap.docs){
        const updated=rev(doc.updateTime),created=rev(doc.createTime);
        const data=doc.data();
        const payload=JSON.stringify(encode(c.path==="accounts"?protectedAccount(doc.ref.path,data,updated):data));
        const size=Buffer.byteLength(payload,"utf8");
        if(size>900000)throw Error("document_exceeds_migration_body_limit");
        if(rows.length&&(pageBytes+size>100000||rows.length>=30)){await submit(c.path,rows);rows=[];pageBytes=0;}
        rows.push({id:doc.id,payload,hash:hash(payload),updated,created});
        pageBytes+=size;bytes+=size;count++;
      }
      await submit(c.path,rows);
      cursor=snap.docs[snap.docs.length-1].id;
      if(snap.size<pageLimit){exhausted=true;break;}
    }
    // A manifest describes this run's verified suffix, not the entire collection.
    stage="collection_manifest";await d1Request("migration/collection",{runId:RUN,collection:c.path,count});
    total+=count;collections++;
    charge(10);const finalSourceCount=(await c.count().get()).data().count;
    const {items:latest}=await d1Request<{items:{collection_path:string;count:number;last_id:string}[]}>("migration/coverage");
    const actual=latest.find(x=>x.collection_path===c.path)?.count??0;
    const done=(exhausted||base+count===sourceCount)&&finalSourceCount===actual;
    statusRows.push({path:c.path,source:finalSourceCount,copied:actual,complete:done});
    console.log(JSON.stringify({collection:c.path,sourceCount:finalSourceCount,copied:actual,newlyVerified:count,complete:done,bytesSoFar:bytes}));
    if(!done){complete=false;reason=reason??"source_membership_or_budget";}
  }
  const fullyCovered=statusRows.length===pending.length&&statusRows.every(r=>r.complete);
  const result=await d1Request("migration/finish",{runId:RUN,status:fullyCovered?"verified":"partial",collections,count:total,scope:"historical root + known nested prefix coverage; final delta and unknown nested audit remain",reason:fullyCovered?null:reason});
  console.log(JSON.stringify({operation:"document_migration_resume",rootCount:root.length,knownPaths:pending.length,completedPaths:statusRows.filter(r=>r.complete).length,newlyVerified:total,bytes,fullyCovered,reason,sourceUnits,result}));
  if(!fullyCovered)process.exitCode=1;
}
main().catch(async(error:unknown)=>{
  // Do not log exception bodies containing Firestore payload or credentials.
  console.error(JSON.stringify({message:"D1 document migration failed; verified pages retained; live publisher unaffected.",collection:activeCollection,stage,error:safeError(error)}));
  if(runOpened)try{await d1Request("migration/abort",{runId:RUN,reason:safeError(error)});}catch{}
  process.exitCode=1;
});
