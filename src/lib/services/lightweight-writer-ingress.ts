import { z } from "zod";
import { adminDb } from "@/lib/firebase/admin";
import { getCharacterVersion } from "@/lib/character-version";
import { isPublishingEnabled } from "@/lib/account-gates";
import { hasExperimentSourceLeak } from "@/lib/experiment-copy-boundary";
import { lightweightWriterGap, normalizedDraftText, draftTextWithHashtags } from "@/lib/services/draft-service";
const COLLECTION="buzz_fallback_packets";
const PORTAL="https://my-portal-agent.netlify.app/internal/tweets-writer-claim";
const RUN=/^tweets-draft-replenishment--(\d{8})--(0430|1030|1430|2030|manual(?:[a-z0-9]{6})?)$/;
export const writerStageSchema=z.object({
  writerGrant:z.string().min(16).max(2048).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
  accountId:z.string().min(1).max(55).regex(/^[A-Za-z0-9_.-]+$/),
  characterVersion:z.number().int().positive(),
  drafts:z.array(z.object({text:z.string().trim().min(1).max(500)}).strict()).min(1).max(5),
  sourceReferences:z.array(z.object({draftIndex:z.number().int().min(0).max(4),url:z.string().url().max(1000).refine(v=>/^https?:\/\//i.test(v))}).strict()).max(10).optional()
}).strict();
export type WriterStageInput=z.infer<typeof writerStageSchema>;
export function writerPacketId(runId:string,accountId:string){
  const r=RUN.exec(runId);
  if(!r||!(/^[A-Za-z0-9_.-]{1,55}$/).test(accountId))throw Error("Invalid Writer claim or account");
  return "lw-"+r[1]+"-"+r[2]+"-"+accountId.replace(/\./g,"-");
}
export async function verifyWriterGrant(grant:string,fetcher=fetch,now=Date.now()){
  const r=await fetcher(PORTAL,{method:"POST",headers:{Authorization:"Bearer "+grant},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw Error("Writer claim verification rejected ("+r.status+")");
  const data=await r.json() as {authorized?:boolean;runId?:string;expiresAt?:number};
  if(data.authorized!==true||!data.runId||!RUN.test(data.runId)||!Number.isSafeInteger(data.expiresAt)||data.expiresAt!*1000<=now||data.expiresAt!*1000>now+300000)throw Error("Writer claim verification invalid");
  return {runId:data.runId,expiresAt:data.expiresAt!};
}
export function assertWriterRunCapacity(rows: Array<{workAccountId?:string;lightweightWriterPacket?:{drafts?:unknown[]}}>,accountId:string,count:number){
  if(rows.length>=6||rows.some(r=>r.workAccountId===accountId)||rows.reduce((n,r)=>n+(r.lightweightWriterPacket?.drafts?.length??20),0)+count>20)throw Error("Writer slot capacity or duplicate account");
}
export async function stageLightweightWriter(input:unknown,store=adminDb,verify=verifyWriterGrant){
  const args=writerStageSchema.parse(input);
  const claim=await verify(args.writerGrant);
  const id=writerPacketId(claim.runId,args.accountId);
  const col=store.collection(COLLECTION),ref=col.doc(id);
  const packet={schemaVersion:1,runId:id,accountId:args.accountId,characterVersion:args.characterVersion,drafts:args.drafts};
  const sources=args.sourceReferences??[];
  if(sources.some(s=>s.draftIndex>=args.drafts.length))throw Error("Invalid source draft index");
  return store.runTransaction(async tx=>{
    if(Date.now()>=claim.expiresAt*1000)throw Error("Writer claim expired");
    const old=await tx.get(ref);
    if(old.exists){
      if(old.get("writerRoutineRunId")!==claim.runId||JSON.stringify(old.get("lightweightWriterPacket"))!==JSON.stringify(packet)||JSON.stringify(old.get("sourceReferences")??[])!==JSON.stringify(sources))throw Error("Writer packet ID already exists with different input");
      return {packetId:id,status:String(old.get("status")),replayed:true};
    }
    const account=await tx.get(store.collection("accounts").doc(args.accountId));
    const a=account.data()??{};
    if(!account.exists||a.platform!=="threads"||!isPublishingEnabled(a)||getCharacterVersion(a)!==args.characterVersion)throw Error("Writer account disabled or character version changed");
    const current=await tx.get(store.collection("drafts").where("target_account_id","==",args.accountId));
    const usable=current.docs.filter(d=>["draft","scheduled"].includes(d.get("status"))&&(d.get("character_version")??1)===args.characterVersion).length;
    if(args.drafts.length>lightweightWriterGap(usable))throw Error("Writer inventory gap exceeded");
    const min=typeof a.minPostLength==="number"&&a.minPostLength>0?a.minPostLength:0;
    const max=Math.min(typeof a.maxPostLength==="number"&&a.maxPostLength>0?a.maxPostLength:500,500);
    const seen=new Set(current.docs.map(d=>normalizedDraftText(draftTextWithHashtags(String(d.get("text")??""),d.get("hashtags")??[]))));
    for(const d of args.drafts){const n=normalizedDraftText(d.text);if(d.text.length<min||d.text.length>max||hasExperimentSourceLeak(args.accountId,d.text)||seen.has(n))throw Error("Writer copy violates length, source boundary or duplicate gate");seen.add(n);}
    const prior=await tx.get(col.where("writerRoutineRunId","==",claim.runId).limit(7));
    assertWriterRunCapacity(prior.docs.map(d=>d.data()),args.accountId,args.drafts.length);
    const pending=await tx.get(col.where("workAccountId","==",args.accountId).where("status","in",["ready_for_harness","processing"]).limit(1));
    if(!pending.empty)throw Error("Existing unresolved Relay packet for this account");
    if(Date.now()>=claim.expiresAt*1000)throw Error("Writer claim expired");
    tx.create(ref,{status:"ready_for_harness",staged_by:"chatgpt-routine-worker",writerExecutionMode:/--manual(?:[a-z0-9]{6})?$/.test(claim.runId)?"manual-owner-request":"scheduled",workAccountId:args.accountId,writerRoutineRunId:claim.runId,sourceMode:"lightweight",created_at:new Date().toISOString(),lightweightWriterPacket:packet,sourceReferences:sources});
    return {packetId:id,status:"ready_for_harness",replayed:false};
  });
}
export async function getLightweightWriterPacket(packetId:string,store=adminDb){
  if(!/^lw-\d{8}-(0430|1030|1430|2030|manual(?:[a-z0-9]{6})?)-[A-Za-z0-9_-]{1,55}$/.test(packetId))throw Error("Invalid Writer packet ID");
  const ref=store.collection(COLLECTION).doc(packetId),snap=await ref.get();
  if(!snap.exists)return {packetId,found:false,verifiedDraftIds:[]};
  const packet=snap.get("lightweightWriterPacket");
  if(!packet||packet.runId!==packetId||snap.get("sourceMode")!=="lightweight")throw Error("Not a lightweight Writer packet");
  const receipt=(snap.get("saved_accounts")??[]).flatMap((a:{accountId:string;draftIds:string[]})=>a.accountId===packet.accountId?a.draftIds:[]);
  const ids=Array.from(new Set<string>(receipt));
  if(ids.length>5)throw Error("Invalid saved draft receipt");
  const docs=ids.length?await store.getAll(...ids.map(id=>store.collection("drafts").doc(id))):[];
  const verifiedDraftIds=docs.filter(d=>d.exists&&d.get("target_account_id")===packet.accountId&&d.get("character_version")===packet.characterVersion&&d.get("provenance.batchId")===packetId&&packet.drafts.some((x:{text:string})=>x.text.trim()===d.get("text"))).map(d=>d.id);
  return {packetId,found:true,status:snap.get("status"),accountId:packet.accountId,characterVersion:packet.characterVersion,writerRoutineRunId:snap.get("writerRoutineRunId"),stagedCount:packet.drafts.length,receiptDraftIds:ids,verifiedDraftIds,unverifiedDraftIds:ids.filter(id=>!verifiedDraftIds.includes(id))};
}
