import { z } from "zod";
import { createHash } from "node:crypto";
import { adminDb } from "@/lib/firebase/admin";
import { getCharacterVersion } from "@/lib/character-version";
import { isPublishingEnabled } from "@/lib/account-gates";
import { verifyEvidenceSources } from "@/lib/buzz-replenishment-evidence";
import type { ExternalPostDoc, ExternalPostObservationDoc } from "@/lib/types";
const WORK="buzz_replenishment_work", BRIEFS="buzz_editorial_briefs";
const accountIdSchema=z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);
const str=(n:number)=>z.string().trim().min(1).max(n);
const sourceId=str(200).refine(v=>!v.includes("/")&&!/[\x00-\x1f]/.test(v),"Invalid document ID");
const refSource=z.object({postId:sourceId,receiptId:sourceId}).strict();
const primarySource=z.object({url:z.string().url().max(1500).refine(v=>v.startsWith("https://")),checkedAt:str(50),verifiedFacts:str(1500),limits:str(1000)}).strict();
export const editorialNoteShape=z.object({
 accountId:accountIdSchema,characterVersion:z.number().int().positive(),workFingerprint:z.string().regex(/^[a-f0-9]{64}$/),
 sourceRefs:z.array(refSource).max(2).default([]),primarySources:z.array(primarySource).max(2).default([]),
 observation:str(1500),angle:str(1000),readerHypothesis:str(1000),limits:str(1500),
 consumerModelRefs:z.array(str(150)).max(5).default([]),consumerModelNonuseReason:z.string().trim().max(500).default("")
}).strict();
export const editorialNoteSchema=editorialNoteShape.refine(x=>x.sourceRefs.length+x.primarySources.length>0&&x.sourceRefs.length+x.primarySources.length<=2,"Provide 1–2 source references").refine(x=>x.consumerModelRefs.length>0||!!x.consumerModelNonuseReason,"Consumer model or nonuse reason required");
const digest=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const norm=(x:unknown)=>String(x??"").normalize("NFKC").replace(/\s+/g,"").trim().toLowerCase();
type NoteRecord={id?:string;characterVersion?:number;status?:string;expiresAt?:string;angle?:string;sourceEvidence?:unknown[];primarySources?:unknown[]};
type WorkRecord={fingerprint?:string;characterVersion?:number;preparedAt?:string;recentPosts?:unknown[];research?:{sources?:WorkSource[]}};
type WorkSource={evidenceRole?:string;post:ExternalPostDoc;receipt:ExternalPostObservationDoc};
const active=(n:NoteRecord,version:number,now:number)=>n?.characterVersion===version&&n?.status==="reference_only"&&Date.parse(n.expiresAt??"")>now;
function sourceKey(x:unknown){if(!x||typeof x!=="object"||!("url" in x))return null;return typeof x.url==="string"?x.url:null}
function noteKeys(n:NoteRecord){return [...(Array.isArray(n?.sourceEvidence)?n.sourceEvidence:[]),...(Array.isArray(n?.primarySources)?n.primarySources:[])].map(sourceKey).filter(Boolean);}
export function assertEditorialNoteCapacity(notes:NoteRecord[],version:number,now:number,angle:string,urls:string[]){
 if(notes.filter(n=>active(n,version,now)).length>=2)throw Error("Two active reference notes already exist");
 if(notes.some(n=>n.characterVersion===version&&(norm(n.angle)===norm(angle)||noteKeys(n).some(u=>urls.includes(u!)))))throw Error("Existing source or angle; do not repeat");
}
function usableAccount(a:{platform?:string;autoPostEnabled?:boolean;character_version?:number}|undefined,version:number){return a?.platform==="threads"&&isPublishingEnabled(a)&&getCharacterVersion(a)===version;}
function extractWork(w:WorkRecord){return {fingerprint:w.fingerprint??null,characterVersion:w.characterVersion??null,preparedAt:w.preparedAt??null,recentPosts:Array.isArray(w.recentPosts)?w.recentPosts.slice(0,12):[],sources:(Array.isArray(w.research?.sources)?w.research.sources:[]).filter((s:WorkSource)=>s.evidenceRole==="topic_source").slice(0,15).map((s:WorkSource)=>({post:s.post,receiptId:s.receipt?.id}))};}
export async function getEditorialNoteWork(accountId:string,store=adminDb){
 accountId=accountIdSchema.parse(accountId);
 const [a,w,b]=await Promise.all([store.collection("accounts").doc(accountId).get(),store.collection(WORK).doc(accountId).get(),store.collection(BRIEFS).doc(accountId).get()]);
 if(!a.exists||a.get("platform")!=="threads"||!isPublishingEnabled(a.data()??{}))throw Error("Ineligible editorial account");
 const version=getCharacterVersion(a.data()??{}),notes:NoteRecord[]=b.get("lightweightNotes")??[];
 if(!Array.isArray(notes))throw Error("Invalid note store");
 return {accountId,characterVersion:version,concept:a.get("concept")??"",work:w.exists?extractWork(w.data() as WorkRecord):null,activeNotes:notes.filter(n=>active(n,version,Date.now())).length,existingNotes:notes.map(n=>({id:n.id,characterVersion:n.characterVersion,angle:n.angle,urls:noteKeys(n),expiresAt:n.expiresAt})),bundleSourceUrls:(Array.isArray(b.get("bundles"))?b.get("bundles"):[]).flatMap((x:NoteRecord)=>noteKeys(x)),briefCharacterVersion:b.get("characterVersion")??null};
}
export async function saveEditorialReferenceNote(input:unknown,store=adminDb,now=Date.now()){
 const x=editorialNoteSchema.parse(input);
 const id="ln-"+digest(x).slice(0,32);
 const ref=store.collection(BRIEFS).doc(x.accountId);
 return store.runTransaction(async tx=>{
  const a=await tx.get(store.collection("accounts").doc(x.accountId));
  const w=await tx.get(store.collection(WORK).doc(x.accountId));
  const b=await tx.get(ref);
  if(!a.exists||!usableAccount(a.data(),x.characterVersion))throw Error("Editorial account/version changed");
  if(!w.exists||w.get("fingerprint")!==x.workFingerprint||w.get("characterVersion")!==x.characterVersion)throw Error("Editorial work fingerprint changed");
  const notes:NoteRecord[]=b.get("lightweightNotes")??[],bundles:NoteRecord[]=b.get("bundles")??[];
  if(!Array.isArray(notes)||!Array.isArray(bundles))throw Error("Invalid editorial note or bundle store");
  const existing=notes.find(n=>n.id===id);
  if(existing)return {noteId:id,replayed:true,note:existing};
  // The parent version labels strict bundles, not version-explicit notes.
  // Preserve it verbatim, even when a newer account needs reference notes.
  const sources:WorkSource[]=Array.isArray(w.get("research.sources"))?w.get("research.sources"):[];
  const evidence:Array<{id:string;url:string;author:string;createdAt:string;fetchedAt:string;receiptId:string;textHash:string;queryId:string;lane:string;origin:string;metrics:Record<string,unknown>;observation:string}>=[]; let expiry=now+72*3600000;
  for(const r of x.sourceRefs){
   const source=sources.find((s:WorkSource)=>s.evidenceRole==="topic_source"&&s.post?.id===r.postId&&s.receipt?.id===r.receiptId);
   if(!source)throw Error("Source not in current topic evidence");
   const p=await tx.get(store.collection("external_posts").doc(r.postId));
   const o=await tx.get(store.collection("external_post_observations").doc(r.receiptId));
   if(!p.exists||!o.exists)throw Error("Missing canonical source");
   const post={...p.data(),id:p.id} as ExternalPostDoc,receipt={...o.data(),id:o.id} as ExternalPostObservationDoc;
   if(post.text!==source.post.text||receipt.text_hash!==source.receipt.text_hash||receipt.target_account_id!==x.accountId||receipt.discovery_origin!=="account_keyword"||!verifyEvidenceSources([receipt],new Map([[post.id,post]]),now).verified.length)throw Error("Canonical source verification failed");
   expiry=Math.min(expiry,Date.parse(receipt.fetched_at)+30*86400000,Date.parse(receipt.created_at)+365*86400000);
   evidence.push({id:post.id,url:receipt.canonical_url,author:receipt.author_handle,createdAt:receipt.created_at,fetchedAt:receipt.fetched_at,receiptId:receipt.id,textHash:receipt.text_hash,queryId:receipt.discovery_query_id,lane:receipt.discovery_mode,origin:receipt.discovery_origin,metrics:Object.fromEntries(Object.entries(receipt.metrics??{}).filter(([,v])=>v!==null&&v!==undefined)),observation:x.observation});
  }
  for(const p of x.primarySources){const t=Date.parse(p.checkedAt);if(!Number.isFinite(t)||t>now||t<now-86400000)throw Error("Primary source observation is stale or future-dated");expiry=Math.min(expiry,t+72*3600000);}
  if(expiry<=now)throw Error("Editorial evidence expired");
  const urls=[...evidence,...x.primarySources].map(s=>s.url);
  if(new Set(urls).size!==urls.length)throw Error("Duplicate sources");
  assertEditorialNoteCapacity(notes,x.characterVersion,now,x.angle,urls);
  if(bundles.some(n=>noteKeys(n).some(u=>urls.includes(u!))))throw Error("Source already present in strict bundle");
  const note={id,kind:"lightweight_editorial_note",status:"reference_only",accountId:x.accountId,characterVersion:x.characterVersion,preparedAt:new Date(now).toISOString(),expiresAt:new Date(expiry).toISOString(),workFingerprint:x.workFingerprint,sourceEvidence:evidence,primarySources:x.primarySources,primarySourceVerification:"agent_reported_not_server_fetched",observation:x.observation,angle:x.angle,readerHypothesis:x.readerHypothesis,limits:x.limits,consumerModelRefs:x.consumerModelRefs,consumerModelNonuseReason:x.consumerModelNonuseReason,preparedBy:"authenticated-agent"};
  if(b.exists)tx.update(ref,{lightweightNotes:[...notes,note]});
  else tx.create(ref,{schemaVersion:1,accountId:x.accountId,characterVersion:x.characterVersion,concept:a.get("concept")??"",updatedAt:note.preparedAt,bundles:[],lightweightNotes:[note]});
  return {noteId:id,replayed:false,note};
 });
}
export async function getEditorialReferenceNote(accountId:string,noteId:string,store=adminDb){
 accountId=accountIdSchema.parse(accountId);if(!/^ln-[a-f0-9]{32}$/.test(noteId))throw Error("Invalid note ID");
 const s=await store.collection(BRIEFS).doc(accountId).get(),notes:NoteRecord[]=s.get("lightweightNotes")??[];
 const note=Array.isArray(notes)?notes.find(n=>n.id===noteId):null;
 return {found:!!note,note:note??null,bundleDigest:digest(s.get("bundles")??[])};
}
