import {getApps} from "firebase-admin/app";
import {legacyAdminDb} from "@/lib/firebase/admin";
import {d1Request,D1PublisherError} from "@/lib/services/d1-runtime-client";
import {sourceEvidence,type RestDocument} from "@/lib/d1/reconciliation-codec";
type Task={kind:"parent"|"collection"|"reverse";path:string;cursor:string};
type Page={documents?:RestDocument[];collectionIds?:string[];nextPageToken?:string};
type Receipt={ok:boolean;count?:number;rowsRead?:number;rowsWritten?:number;replayed?:boolean};
const RUN="reconcile-"+(process.env.GITHUB_RUN_ID??"manual")+"-"+(process.env.GITHUB_RUN_ATTEMPT??"1");
const PAGE=20,MAX_SOURCE=4998,MAX_DOCS=1000,MAX_D1_WRITES=6000,MAX_D1_READS=100000;
let sourceUnits=0,docs=0,pages=0,d1Reads=0,d1Writes=0;
function charge(n:number){if(sourceUnits+n>MAX_SOURCE)throw Error("source_budget_exhausted");sourceUnits+=n;}
function sourceBase(){
 const raw=process.env.FIREBASE_SERVICE_ACCOUNT;if(!raw)throw Error("source_credential_missing");
 const info=JSON.parse(raw.trim().startsWith("{")?raw:Buffer.from(raw,"base64").toString("utf8"));
 if(typeof info.project_id!=="string"||!/^[a-z0-9-]+$/.test(info.project_id))throw Error("invalid_project_id");
 return "projects/"+info.project_id+"/databases/(default)/documents";
}
let token:{access_token:string;expires_in:number}|undefined,tokenUntil=0;
async function rest(resource:string,method:"GET"|"POST",params?:URLSearchParams,body?:unknown):Promise<Page>{
 if(!token||Date.now()>tokenUntil){
  const credential=getApps()[0]?.options.credential;if(!credential)throw Error("source_credential_missing");
  token=await credential.getAccessToken();tokenUntil=Date.now()+Math.max(0,token.expires_in-60)*1000;
 }
 const url="https://firestore.googleapis.com/v1/"+resource+(params?"?"+params.toString():"");
 const r=await fetch(url,{method,headers:{Authorization:"Bearer "+token.access_token,"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{}),redirect:"error",signal:AbortSignal.timeout(30000)});
 if(!r.ok){const status=(await r.json().catch(()=>null))?.error?.status;
  if(r.status===429||status==="RESOURCE_EXHAUSTED")throw Error("firestore_quota_exhausted");
  throw Error("source_http_"+r.status);
 }
 return await r.json() as Page;
}
const escaped=(p:string)=>p.split("/").map(encodeURIComponent).join("/");
async function main(){
 const control=await d1Request<{control:{mode:string}}>("data/status");
 if(control.control.mode!=="active")throw Error("reconciliation_requires_active_authority");
 // A failed or interrupted run burns its entire Pacific-day reservation.
 const reservation=await d1Request<{granted:boolean;quotaDay:string}>("migration/reserve-read-budget",{runId:RUN});
 if(!reservation.granted){console.log(JSON.stringify({event:"reconciliation_skipped",reason:"daily_source_reservation_used",day:reservation.quotaDay}));return;}
 const base=sourceBase();
 const reference=(name:string)=>{if(!name.startsWith(base+"/"))throw Error("cross_database_reference");return legacyAdminDb.doc(name.slice(base.length+1));};
 const start=Date.now();
 while(sourceUnits+PAGE+1<=MAX_SOURCE&&docs<MAX_DOCS&&d1Writes<MAX_D1_WRITES&&d1Reads<MAX_D1_READS&&Date.now()-start<25*60000){
  const {task}=await d1Request<{task:Task|null}>("migration/reconcile/next",{runId:RUN});
  if(!task){console.log(JSON.stringify({event:"reconciliation_stage_traversal_exhausted",sourceUnits,docs,pages,d1Reads,d1Writes,parity:"pending_manual_conflict_review"}));return;}
  let items:unknown[]=[],nextCursor="",done=true;
  if(task.kind==="collection"){
   const size=Math.min(PAGE,MAX_DOCS-docs);
   charge(size+1);
   const query=new URLSearchParams({showMissing:"true",pageSize:String(size)});
   if(task.cursor)query.set("pageToken",task.cursor);
   const result=await rest(base+"/"+escaped(task.path),"GET",query);
   if(result.documents&&result.documents.length>size)throw Error("source_page_limit_exceeded");
   items=(result.documents??[]).map(doc=>sourceEvidence(doc,task.path,base,reference));
   docs+=items.length;nextCursor=result.nextPageToken??"";done=!nextCursor;
  }else if(task.kind==="parent"){
   charge(1); // metadata operation; estimate, not provider billing telemetry
   const result=await rest(base+(task.path?"/"+escaped(task.path):"")+":listCollectionIds","POST",undefined,{pageSize:PAGE,...(task.cursor?{pageToken:task.cursor}:{})});
   items=result.collectionIds??[];
   if(items.length>PAGE)throw Error("source_page_limit_exceeded");
   charge(items.length);nextCursor=result.nextPageToken??"";done=!nextCursor;
  }
  const r=await d1Request<Receipt>("migration/reconcile/page",{runId:RUN,kind:task.kind,collectionPath:task.path,cursor:task.cursor,nextCursor,done,items});
  if(!r.ok||r.replayed||!Number.isSafeInteger(r.rowsRead)||!Number.isSafeInteger(r.rowsWritten))throw Error("unverified_stage_receipt");
  d1Reads+=(r.rowsRead??0)+20;d1Writes+=(r.rowsWritten??0)+2;pages++;
 }
 console.log(JSON.stringify({event:"reconciliation_partial",sourceUnits,docs,pages,d1Reads,d1Writes,parity:"pending"}));
}
main().catch((e:unknown)=>{const message=e instanceof Error?e.message:"unknown";console.error(JSON.stringify({event:"reconciliation_stopped",reason:e instanceof D1PublisherError?"d1_http_"+e.status+"_"+(/^[a-z0-9_]{1,80}$/.test(e.kind)?e.kind:"other"):/^[a-z0-9_]{1,80}$/.test(message)?message:"redacted_source_or_transport_error",sourceUnits,docs,pages,d1Reads,d1Writes}));process.exitCode=1;});
