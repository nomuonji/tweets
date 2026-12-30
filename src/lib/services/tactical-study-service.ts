import {z} from "zod";
import {adminDb} from "@/lib/firebase/admin";
import {getCharacterVersion} from "@/lib/character-version";
import {STRATEGY_POOL_COLLECTION,type StrategyRecord} from "@/lib/strategy-preparation";
import {strategyId} from "@/lib/services/strategy-preparation-service";
import {bindTacticalObservations,summarizeTacticalObservations,type TacticalPost,type TacticalStudyRecord} from "@/lib/tactical-study";

const line=z.string().trim().min(1).max(4000);
const arm=z.enum(["control","variant"]);
export const tacticalStudyInput=z.object({
  mode:z.enum(["retrospective","offline_plan"]),title:line.max(300),hypothesis:line,factor:line,
  control:line,variant:line,classification_rule:line,metric:z.literal("fixed_72h_impressions"),
  threshold:z.number().int().min(1).max(1000000000),min_per_arm:z.number().int().min(5).max(50),
  audience:line,mechanism:line,success:line,falsifier:line,limitations:line,next_step:line,
  source_refs:z.array(line.max(1500)).min(1).max(30),
  examples:z.array(z.object({arm,text:line,assessment:line}).strict()).max(20),
  labels:z.array(z.object({post_id:line.max(256),arm}).strict()).max(50),
}).strict().superRefine((x,ctx)=>{
  if(x.mode==="offline_plan"&&(x.labels.length||!x.examples.some(e=>e.arm==="control")||!x.examples.some(e=>e.arm==="variant")))ctx.addIssue({code:"custom",message:"Offline plan needs both comparison texts and no observed labels"});
  if(x.mode==="retrospective"&&!x.labels.length)ctx.addIssue({code:"custom",message:"Retrospective study needs complete classified observations"});
});
const parent=(id:string)=>adminDb.collection(STRATEGY_POOL_COLLECTION).doc(strategyId.parse(id));
const decorate=(r:TacticalStudyRecord,currentRevision:number)=>({...r,
  historical_revision:r.strategy_revision!==currentRevision,
  result:r.mode==="retrospective"?summarizeTacticalObservations(r.observations,r.threshold,r.min_per_arm):null,
  deployment_authorized:false as const, causal_effect_verified:false as const});
// The normal standalone tool still verifies the parent with a fresh point read.
// The only snapshot caller is the server-rendered preparation dashboard, which
// already read the same registered parent from D1 for this render. Its study
// label is relative to that displayed revision, not a fresh ownership witness.
export function createTacticalStudyListReaders(db:Pick<FirebaseFirestore.Firestore,"collection">=adminDb){
  const studyParent=(id:string)=>db.collection(STRATEGY_POOL_COLLECTION).doc(strategyId.parse(id));
  const studyQuery=(ref:FirebaseFirestore.DocumentReference,limit:number)=>ref.collection("tactical_studies").orderBy("created_at","desc").limit(limit);
  const result=(snap:FirebaseFirestore.QuerySnapshot,revision:number,limit:number)=>({
    items:snap.docs.map(d=>decorate({...d.data(),id:d.id} as TacticalStudyRecord,revision)),limit
  });
  async function listTacticalStudies(strategyIdValue:string,limit=30){
    const ref=studyParent(strategyIdValue);
    const [strategy,snap]=await Promise.all([ref.get(),studyQuery(ref,limit).get()]);
    if(!strategy.exists)throw Error("Strategy not found");
    return result(snap,(strategy.data() as StrategyRecord).revision,limit);
  }
  /** Server-render only: pass an actual item from listStrategyPreparations in
   * this render, not a client input or cached prior request. Standalone MCP
   * and all mutation/authorization gates use their existing live reads. */
  async function listTacticalStudiesForRenderedStrategy(strategy:Readonly<Pick<StrategyRecord,"id"|"revision">>,limit=30){
    const ref=studyParent(strategy.id);
    if(!Number.isSafeInteger(strategy.revision)||strategy.revision<0)
      return listTacticalStudies(strategy.id,limit);
    const snap=await studyQuery(ref,limit).get();
    return result(snap,strategy.revision,limit);
  }
  return {listTacticalStudies,listTacticalStudiesForRenderedStrategy};
}
export const {listTacticalStudies,listTacticalStudiesForRenderedStrategy}=createTacticalStudyListReaders();
/** Immutable records. Read canonical metrics, reject partial/foreign assignments. Never write posts, drafts, offers or accounts. */
export async function createTacticalStudy(strategyIdValue:string,id:string,expectedStrategyRevision:number,input:unknown){
  const parsed=tacticalStudyInput.parse(input);
  const ref=parent(strategyIdValue),target=ref.collection("tactical_studies").doc(strategyId.parse(id));
  return adminDb.runTransaction(async tx=>{
    const [s,existing]=await Promise.all([tx.get(ref),tx.get(target)]);
    if(!s.exists)throw Error("Strategy not found");
    if(existing.exists)throw Error("Study ID already exists; create a new follow-up record");
    const strategy=s.data() as StrategyRecord;
    if(strategy.revision!==expectedStrategyRevision)throw Error("Strategy revision conflict");
    const account=await tx.get(adminDb.collection("accounts").doc(strategy.account_id));
    if(!account.exists||getCharacterVersion(account.data() as Parameters<typeof getCharacterVersion>[0])!==strategy.baseline_character_version)throw Error("Character version changed; refresh baseline");
    let observations:TacticalStudyRecord["observations"]=[];
    if(parsed.mode==="retrospective"){
      const posts=await tx.get(adminDb.collection("posts").where("account_id","==",strategy.account_id).where("created_at",">=","1970-01-01T00:00:00Z").orderBy("created_at","desc").limit(50));
      observations=bindTacticalObservations(posts.docs.map(d=>({...d.data(),id:d.id}) as TacticalPost),strategy.account_id,strategy.baseline_character_version,parsed.labels);
    }
    const record:TacticalStudyRecord={...parsed,id,strategy_id:strategyIdValue,strategy_revision:strategy.revision,account_id:strategy.account_id,character_version:strategy.baseline_character_version,created_at:new Date().toISOString(),source_scope:parsed.mode==="retrospective"?"All eligible posts among latest 50 at capture; exact 72–<78h, explicit current character version; chronological halves":"Offline comparison plan; no market observation",observations};
    tx.create(target,record);
    return decorate(record,strategy.revision);
  });
}
