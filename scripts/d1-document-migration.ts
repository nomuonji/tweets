import { createHash, createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";
import { FieldPath, Timestamp, GeoPoint, DocumentReference } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import { d1Request } from "@/lib/services/d1-runtime-client";
const RUN="github-"+(process.env.GITHUB_RUN_ID??"manual")+"-"+(process.env.GITHUB_RUN_ATTEMPT??"1");
const MAX_DOCS=Number(process.env.D1_MIGRATION_MAX_DOCS??8000);
const MAX_BYTES=Number(process.env.D1_MIGRATION_MAX_BYTES??100000000);
const MAX_MS=8*60000;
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
  const r=await d1Request<{ok:boolean;verified:number}>("migration/page",{runId:RUN,collection,pageId,rows});
  if(!r.ok||r.verified!==rows.length)throw Error("readback_mismatch");
}
async function main(){
  await d1Request("migration/begin",{runId:RUN});
  // Root order puts the remaining operational authorization and inventory
  // first; high-volume research is deliberately last to reserve quota.
  const root=await adminDb.listCollections();
  const priority=["accounts","drafts","buzz_fallback_packets","buzz_harness_runs","agent_operations","posts","settings","products","owned_content_sources","owned_content_items","external_posts","external_post_observations"];
  const rank=(s:string)=>{const i=priority.indexOf(s);return i===-1?9.5:i;};
  const pending=root.slice().sort((a,b)=>rank(a.id)-rank(b.id)||a.id.localeCompare(b.id));
  const rootCount=root.length;
  // Explicitly discover nested collection paths for known parent collections.
  // Leaf-root coverage is verified separately; no claim of full graph until
  // the comprehensive nested path audit has been completed.
  const nestedParents=new Set(["accounts","strategy_preparation","products","owned_content_sources","owned_content_items","buzz_harness_runs"]);
  while(pending.length){
    if(total>=MAX_DOCS||bytes>=MAX_BYTES||Date.now()-started>MAX_MS){complete=false;reason="bounded_run_budget";break;}
    const c=pending.shift()!;
    const sourceCount=(await c.count().get()).data().count;
    if(sourceCount>MAX_DOCS-total){complete=false;reason="collection_exceeds_remaining_budget";console.log(JSON.stringify({skippedCollection:c.path,sourceCount,reason}));continue;}
    let count=0,cursor:string|undefined;
    for(;;){
      let query=c.orderBy(FieldPath.documentId()).limit(50);
      if(cursor)query=query.startAfter(cursor);
      const snap=await query.get();
      if(!snap.size)break;
      let rows:Row[]=[],pageBytes=0;
      for(const doc of snap.docs){
        const updated=rev(doc.updateTime),created=rev(doc.createTime);
        const data=doc.data();
        const payload=JSON.stringify(encode(c.path==="accounts"?protectedAccount(doc.ref.path,data,updated):data));
        const size=Buffer.byteLength(payload,"utf8");
        if(size>900000)throw Error("document_exceeds_migration_body_limit");
        if(rows.length&&(pageBytes+size>700000||rows.length>=40)){await submit(c.path,rows);rows=[];pageBytes=0;}
        rows.push({id:doc.id,payload,hash:hash(payload),updated,created});
        pageBytes+=size;bytes+=size;count++;
        if(nestedParents.has(c.id)){
          const sub=await doc.ref.listCollections();
          pending.push(...sub);
        }
      }
      await submit(c.path,rows);
      cursor=snap.docs[snap.docs.length-1].id;
      if(snap.size<50)break;
      if(bytes>=MAX_BYTES||Date.now()-started>MAX_MS){complete=false;reason="bounded_run_budget";break;}
    }
    if(count!==sourceCount){complete=false;reason="source_membership_changed_or_budget";console.log(JSON.stringify({collection:c.path,sourceCount,copied:count,reason}));break;}
    await d1Request("migration/collection",{runId:RUN,collection:c.path,count});
    total+=count;collections++;
    console.log(JSON.stringify({collection:c.path,sourceCount,verified:count,bytesSoFar:bytes}));
  }
  const result=await d1Request("migration/finish",{runId:RUN,status:complete?"verified":"partial",collections,count:total,scope:"root collections plus explicit nested-parent discovery; shadow only",reason});
  console.log(JSON.stringify({operation:"document_migration",rootCount,collections,total,bytes,complete,reason,result}));
  if(!complete)process.exitCode=1;
}
main().catch(async()=>{
  // Do not log exception bodies containing Firestore payload or credentials.
  console.error("D1 document migration failed; verified pages retained; live publisher unaffected.");
  try{await d1Request("migration/finish",{runId:RUN,status:"partial",collections,count:total,scope:"shadow",reason:"validation_or_source_failure"});}catch{}
  process.exitCode=1;
});
