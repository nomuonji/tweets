// Staging/compatibility only. Publishing itself never imports this module.
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { adminDb } from "@/lib/firebase/admin";
import { getCharacterVersion } from "@/lib/character-version";
import type { AccountDoc,DraftDoc,PostDoc } from "@/lib/types";
import { d1Request,type PublisherState } from "./d1-runtime-client";
import { sealCredential } from "./d1-credential-box";
import { linkAffiliatePostToProduct } from "./affiliate-tracking-service";
function revision(t:FirebaseFirestore.Timestamp|undefined):string{
  if(!t)throw Error("Missing source revision");
  return new Date(t.seconds*1000).toISOString().slice(0,19)+"."+String(Math.floor(t.nanoseconds/1000)).padStart(6,"0")+"Z";
}
const time=(s:unknown)=>typeof s==="string"&&Number.isFinite(Date.parse(s))?Date.parse(s):null;
export function fullDraftText(d:DraftDoc){
  const hashtags=d.hashtags?.length?" "+d.hashtags.map(t=>t.startsWith("#")?t:"#"+t).join(" "):"";
  return d.text+hashtags;
}
export async function snapshotPublisher(){
  const state=await d1Request<PublisherState>("state");
  if(state.source.open_mutations)throw Error("Source mutation in progress");
  const now=new Date();
  const cutoff=new Date(now.getTime()-48*3600000).toISOString();
  // A consistent read-only Firestore transaction, with explicit bounded caps.
  const source=await adminDb.runTransaction(async tx=>{
    const [accounts,drafts,posts]=await Promise.all([
      tx.get(adminDb.collection("accounts").limit(51)),
      tx.get(adminDb.collection("drafts").limit(501)),
      tx.get(adminDb.collection("posts").where("created_at",">",cutoff).orderBy("created_at","asc").limit(201)),
    ]);
    return {accounts,drafts,posts};
  },{readOnly:true});
  if(source.accounts.size>50||source.drafts.size>500||source.posts.size>200)throw Error("Publisher snapshot exceeds bounded caps");
  const accounts=source.accounts.docs.map(doc=>{
    const a={...doc.data(),id:doc.id} as AccountDoc;
    const enabled=a.autoPostEnabled===true;
    if(enabled&&(a.platform!=="threads"||!a.token_meta?.access_token||!a.token_meta?.user_id))throw Error("Enabled account credential/identity incomplete: "+doc.id);
    const account={id:a.id,platform:a.platform,handle:a.handle,display_name:a.display_name,connected:a.connected,scopes:a.scopes??[],postSchedule:a.postSchedule??[],discoveryEnabled:a.discoveryEnabled??enabled,character_version:getCharacterVersion(a),autoPostEnabled:enabled,created_at:a.created_at,updated_at:a.updated_at,
      credentialUpdatedMs:time(a.token_meta?.refreshed_at)??0,credentialExpiresMs:time(a.token_meta?.expires_at)};
    return {id:a.id,account,enabled:enabled?1:0,version:getCharacterVersion(a),revision:revision(doc.updateTime),lastSlot:time(a.lastPostExecutedAt),credentialBox:enabled?sealCredential(a.id,{access_token:a.token_meta!.access_token,user_id:a.token_meta!.user_id,refresh_token:a.token_meta!.refresh_token??a.token_meta!.access_token,expires_at:a.token_meta!.expires_at,refreshed_at:a.token_meta!.refreshed_at}):null};
  });
  const drafts=source.drafts.docs.map(doc=>{
    const d={...doc.data(),id:doc.id} as DraftDoc;
    if(!d.target_account_id||typeof d.text!=="string"||typeof d.created_at!=="string")throw Error("Invalid source draft");
    // An interrupted legacy publication is never automatically re-sent.
    const unsafe=d.status==="publishing"||d.publish_stage==="publishing"||d.publish_stage==="reconciling";
    const state=unsafe?"ambiguous":(d.status==="scheduled"||d.status==="draft")?"ready":d.status==="failed"?"failed":"cancelled";
    return {id:d.id,accountId:d.target_account_id,payload:d,fullText:fullDraftText(d),revision:revision(doc.updateTime),version:getCharacterVersion(d),createdAt:d.created_at,eligibleAfter:time(d.next_publish_attempt_at)??0,state};
  });
  const receipts=source.posts.docs.map(doc=>{
    const p=doc.data() as PostDoc;
    if(!p.account_id||typeof p.text!=="string"||time(p.created_at)===null)throw Error("Invalid source post receipt");
    return {id:doc.id,accountId:p.account_id,draftId:p.source_draft_id??null,text:p.text,createdMs:time(p.created_at)!};
  });
  const result=await d1Request<{ok:boolean;counts?:{accounts:number;drafts:number;receipts:number}}>("snapshot",{id:randomUUID(),generation:state.source.generation,capturedAt:now.toISOString(),accounts,drafts,receipts});
  if(!result.ok)throw Error("D1 snapshot failed");
  console.log(JSON.stringify({operation:"publisher_snapshot",counts:result.counts,enabled:accounts.filter(a=>a.enabled===1).length,ambiguous:drafts.filter(d=>d.state==="ambiguous").length}));
  return result.counts;
}
type MirrorEvent={attempt_id:string;post_id:string;post_json:string;slot_ms:number;source_revision:string};
export async function mirrorPublisherReceipts(){
  const {items}=await d1Request<{items:MirrorEvent[]}>("outbox");
  let count=0;
  for(const event of items){
    const p=JSON.parse(event.post_json) as PostDoc;
    const draftRef=adminDb.collection("drafts").doc(p.source_draft_id!);
    const postRef=adminDb.collection("posts").doc(p.id);
    const accountRef=adminDb.collection("accounts").doc(p.account_id);
    await adminDb.runTransaction(async tx=>{
      const [draft,post,account]=await Promise.all([tx.get(draftRef),tx.get(postRef),tx.get(accountRef)]);
      if(!account.exists)throw Error("Mirror account missing");
      if(draft.exists&&revision(draft.updateTime)!==event.source_revision)throw Error("Mirror draft revision conflict");
      const prior=post.data();
      if(prior?.source_draft_id&&prior.source_draft_id!==p.source_draft_id)throw Error("Mirror post identity conflict");
      // Do not erase metrics from an independent sync that already saw the post.
      if(post.exists)tx.set(postRef,{...p,metrics:prior?.metrics??p.metrics,score:prior?.score??p.score,fetched_at:prior?.fetched_at??p.fetched_at},{merge:true});
      else tx.set(postRef,p);
      const last=time(account.data()?.lastPostExecutedAt);
      if(last===null||last<event.slot_ms)tx.update(accountRef,{lastPostExecutedAt:DateTime.fromMillis(event.slot_ms,{zone:"Asia/Tokyo"}).toISO()});
      if(draft.exists)tx.delete(draftRef);
    });
    if(p.affiliate_product_id)await linkAffiliatePostToProduct(p);
    await d1Request("mirrored",{attemptId:event.attempt_id});count++;
  }
  if(count)console.log(JSON.stringify({operation:"publisher_receipt_mirror",count}));
}
