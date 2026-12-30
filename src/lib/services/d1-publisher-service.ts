import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { AccountDoc,DraftDoc,PostDoc } from "@/lib/types";
import { getCharacterVersion } from "@/lib/character-version";
import { hasExperimentSourceLeak } from "@/lib/experiment-copy-boundary";
import { publishThreadsPost,reconcileThreadsPost,classifyThreadsApiError } from "@/lib/platforms/threads";
import type { PublishResult } from "@/lib/platforms/types";
import { findDueSlots,selectSlot,SCHEDULE_TIMEZONE } from "./schedule-slots";
import { d1Request,type PublisherControl } from "./d1-runtime-client";
import { openCredential } from "./d1-credential-box";
import { refreshD1PublisherCredentials } from "./d1-token-refresh";
type RuntimeAccount={id:string;account:AccountDoc;credential_box:string;character_version:number;last_slot_ms:number|null;enabled:number;dirty:number};
type Claim={id:string;account_id:string;draft:DraftDoc;draft_id:string;slot_ms:number;phase:string;started_at_ms:number;lease_until_ms:number};
type Summary={publishedCount:number;noDraftAccountIds:string[];lockedAccountIds:string[];failedAccountIds:string[];staleSkippedCount:number};
function text(d:DraftDoc){return d.text+(d.hashtags?.length?" "+d.hashtags.map(t=>t.startsWith("#")?t:"#"+t).join(" "):"");}
function accountWithCredential(row:RuntimeAccount):AccountDoc{
  const token=openCredential(row.id,row.credential_box);
  if(!token.access_token||!token.user_id)throw Error("Incomplete D1 account identity");
  return {...row.account,id:row.id,token_meta:token};
}
async function finalize(a:AccountDoc,c:Claim,result:PublishResult){
  const d=c.draft,fullText=text(d),now=DateTime.utc().toISO()!;
  const post:PostDoc={
    id:"threads_"+result.platform_post_id,account_id:a.id,platform:"threads",platform_post_id:result.platform_post_id,text:fullText,created_at:now,media_type:"text",has_url:fullText.includes("http"),
    metrics:{impressions:0,likes:0,replies:0,reposts_or_rethreads:0,quotes:0,link_clicks:null},score:0,character_version:getCharacterVersion(d),raw:result.raw,url:result.url,fetched_at:now,source_draft_id:d.id,
    ...(d.pattern?{pattern:d.pattern}:{}),...(d.provenance?{draft_provenance:d.provenance}:{}),
    ...(d.owned_content_item_id?{owned_content_item_id:d.owned_content_item_id,owned_content_source_id:d.owned_content_source_id,owned_content_url:d.owned_content_url,owned_content_source_type:d.owned_content_source_type}:{}),
    ...(d.affiliate_product_id?{affiliate_product_id:d.affiliate_product_id,...(d.affiliate_creative_id?{affiliate_creative_id:d.affiliate_creative_id}:{}),affiliate_link_status:"pending" as const}:{})
  };
  const resultRow=await d1Request<{ok:boolean}>("finalize",{attemptId:c.id,post});
  if(!resultRow.ok)throw Error("D1 receipt conflict");
}
async function checkpoint(c:Claim,phase:string,creationId:string|null=null,kind:string|null=null){await d1Request("checkpoint",{id:c.id,phase,creationId,kind});}
export async function executeD1Schedules():Promise<Summary>{
  if(SCHEDULE_TIMEZONE!=="Asia/Tokyo")throw Error("Unexpected publisher timezone");
  const {control,items}=await d1Request<{control:PublisherControl;items:RuntimeAccount[]}>("accounts");
  if(control.mode!=="active"||control.source_fence_verified!==1)throw Error("D1 publisher not active");
  const summary:Summary={publishedCount:0,noDraftAccountIds:[],lockedAccountIds:[],failedAccountIds:[],staleSkippedCount:0};
  const pending=(await d1Request<{items:Claim[]}>("unresolved")).items;
  const now=DateTime.now().setZone(SCHEDULE_TIMEZONE);
  for(const row of items){
    if(row.dirty){summary.lockedAccountIds.push(row.id);continue;}
    try{
      const a=accountWithCredential(row);
      if(a.platform!=="threads")throw Error("Unsupported active platform");
      const previous=pending.find(t=>t.account_id===row.id);
      if(previous){
        // Claimed but not remotely dispatched: expire safely. For any possible
        // dispatch, only reconcile an observed platform success, never retry.
        if(previous.lease_until_ms>Date.now()){summary.lockedAccountIds.push(row.id);continue;}
        if(previous.phase==="claimed"){await checkpoint(previous,"failed",null,"expired_pre_publish");summary.failedAccountIds.push(row.id);continue;}
        if(previous.phase==="publishing")await checkpoint(previous,"ambiguous",null,"expired_remote_checkpoint");
        const recovered=await reconcileThreadsPost(a,text(previous.draft),new Date(previous.started_at_ms).toISOString());
        if(recovered){await finalize(a,previous,recovered);summary.publishedCount++;}
        else summary.lockedAccountIds.push(row.id);
        continue;
      }
      const cursor=row.last_slot_ms===null?null:DateTime.fromMillis(row.last_slot_ms,{zone:SCHEDULE_TIMEZONE});
      const decision=selectSlot(findDueSlots(a.postSchedule??[],now,cursor),now,360);
      if(decision.action==="none")continue;
      if(decision.action==="skip"){
        const skipped=await d1Request<{ok:boolean}>("skip",{accountId:row.id,slotMs:decision.consumeThrough.toMillis(),epoch:control.epoch});
        // A concurrent cursor/authority/lock change can reject this update
        // with HTTP 200 and ok:false. Do not report an unconfirmed skip.
        if(skipped.ok===true)summary.staleSkippedCount++;
        else summary.failedAccountIds.push(row.id);
        continue;
      }
      const {claim}=await d1Request<{claim:Claim|null}>("claim",{id:randomUUID(),accountId:row.id,slotMs:decision.slot.toMillis(),epoch:control.epoch});
      if(!claim){summary.noDraftAccountIds.push(row.id);continue;}
      let mayHavePublished=false;
      try{
        const d=claim.draft;
        if(d.target_account_id!==row.id||d.target_platform!=="threads"||getCharacterVersion(d)!==row.character_version||hasExperimentSourceLeak(row.id,text(d)))throw Error("D1 draft gate rejected");
        const result=await publishThreadsPost(a,{text:text(d),...(d.topic_tag?{topicTag:d.topic_tag}:{})},{
          startedAt:new Date(claim.started_at_ms).toISOString(),
          onProgress:async progress=>{
            if(progress.stage==="publishing"){
              // The SQL checkpoint commits before the first remote request.
              await checkpoint(claim,"publishing",progress.creationId??null);
              mayHavePublished=true;
            }
          },
        });
        await finalize(a,claim,result);summary.publishedCount++;
      }catch(e){
        // If a remote send was possible, leave an ambiguous durable checkpoint.
        // Never let an HTTP timeout or failed receipt write trigger a new post.
        const kind=mayHavePublished?"ambiguous":classifyThreadsApiError("publish",e).kind;
        await checkpoint(claim,mayHavePublished?"ambiguous":"failed",null,kind).catch(()=>undefined);
        summary.failedAccountIds.push(row.id);
      }
    }catch{summary.failedAccountIds.push(row.id);}
  }
  return summary;
}


/** All scheduler invocations share this D1-only cycle. No shadow activation,
 * source staging, receipt mirror or alternate sender is reachable from here. */
export async function runD1PublisherCycle(args:readonly string[]=[]):Promise<number>{
  if(args.includes("--shadow")||args.includes("--activate"))throw Error("Publisher handover retired; historical reconciliation is separate.");
  const state=await d1Request<{control:PublisherControl}>("state?view=control");
  if(state.control.mode!=="active"||state.control.source_fence_verified!==1)throw Error("D1 publisher authority is not active");
  const result=await executeD1Schedules();
  console.log(JSON.stringify({mode:"d1",...result}));
  let failed=result.failedAccountIds.length>0||result.noDraftAccountIds.length>0;
  try{
    const refresh=await refreshD1PublisherCredentials();
    console.log(JSON.stringify({operation:"d1_credential_refresh",...refresh}));
    failed=failed||refresh.failed.length>0;
  }catch{console.warn("D1 credential refresh unavailable");failed=true;}
  return failed?1:0;
}
