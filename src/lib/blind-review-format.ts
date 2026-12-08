import {z} from "zod";
import {blindReviewItemSchema,blindReviewGateKeys} from "@/lib/buzz-harness";

const keySchema=z.enum(["overall",...blindReviewGateKeys]);
export const noteRepairsSchema=z.object({repairs:z.array(z.object({
  textHash:z.string().regex(/^[a-f0-9]{64}$/),key:keySchema,note:z.string().trim().min(30).max(1200)
}).strict()).min(1).max(24)}).strict();
type NoteRepair={textHash:string;key:z.infer<typeof keySchema>;note:string};
type ShortNote=NoteRepair & {minLength:number;maxLength:number};
const repairBatchSchema=(count:number)=>z.object({reviews:z.array(blindReviewItemSchema).length(count)}).strict();

// Only a length defect in a present, otherwise valid PASS explanation is
// eligible. Explicit editorial rejection, changed hashes, missing fields,
// duplicated keys and arbitrary schema errors remain terminal.
export function shortReviewNotes(raw:unknown,expectedHashes:string[]):ShortNote[]|null {
  const parsed=repairBatchSchema(expectedHashes.length).safeParse(raw);
  if(parsed.success)return null;
  const issues=parsed.error.issues;
  if(!issues.length||issues.some(i=>i.code!=="too_small"||i.path[0]!=="reviews"||i.path[i.path.length-1]!=="note"))return null;
  const envelope=raw as {reviews:Array<{textHash:string;decision:string;note:string;checks:Record<string,{pass:boolean;note:string}>}>};
  if(!Array.isArray(envelope.reviews)||envelope.reviews.length!==expectedHashes.length)return null;
  const hashes=new Set(expectedHashes);
  if(hashes.size!==expectedHashes.length)return null;
  if(envelope.reviews.some(r=>!hashes.delete(r.textHash)||r.decision!=="PASS"||blindReviewGateKeys.some(k=>r.checks[k].pass!==true)))return null;
  if(hashes.size!==0)return null;
  const repairs:ShortNote[]=[];
  for(const issue of issues){
    const index=issue.path[1];
    if(typeof index!=="number"||!envelope.reviews[index])return null;
    const review=envelope.reviews[index];
    const key=issue.path.length===3&&issue.path[2]==="note"?"overall":issue.path.length===5&&issue.path[2]==="checks"&&issue.path[4]==="note"?issue.path[3]:null;
    const validKey=keySchema.safeParse(key);
    if(!validKey.success)return null;
    const note=validKey.data==="overall"?review.note:review.checks[validKey.data].note;
    if(typeof note!=="string"||!note.trim())return null;
    repairs.push({textHash:review.textHash,key:validKey.data,note:note.trim(),minLength:validKey.data==="overall"?30:40,maxLength:validKey.data==="overall"?1200:700});
  }
  if(new Set(repairs.map(r=>r.textHash+"|"+r.key)).size!==repairs.length)return null;
  return repairs;
}

export function applyShortReviewNoteRepairs(original:unknown,expectedHashes:string[],response:unknown){
  const needed=shortReviewNotes(original,expectedHashes);
  if(!needed)throw Error("Review is not eligible for note-only repair");
  const {repairs}=noteRepairsSchema.parse(response);
  if(repairs.length!==needed.length)throw Error("Review note repair count mismatch");
  const remaining=new Map(needed.map(r=>[r.textHash+"|"+r.key,r]));
  const cloned=structuredClone(original) as {reviews:Array<{textHash:string;decision:string;note:string;checks:Record<string,{pass:boolean;note:string}>}>};
  for(const repair of repairs){
    const id=repair.textHash+"|"+repair.key,required=remaining.get(id);
    if(!required||repair.note.length<required.minLength||repair.note.length>required.maxLength||!repair.note.startsWith(required.note))throw Error("Review note repair changed the target or original explanation");
    const review=cloned.reviews.find(r=>r.textHash===repair.textHash)!;
    if(repair.key==="overall")review.note=repair.note;
    else review.checks[repair.key].note=repair.note;
    remaining.delete(id);
  }
  if(remaining.size!==0)throw Error("Review note repair omitted required explanation");
  return repairBatchSchema(expectedHashes.length).parse(cloned);
}
