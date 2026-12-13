// The relay role is derived only from a signature-verified GitHub workload
// claim. Production source can use protected headroom only for the exact
// bounded staging reads and single lightweight packet creation. This is
// admission policy, not a new permission or authorization mechanism.
const PACKETS="buzz_fallback_packets";
const RUN=/^tweets-draft-replenishment--\d{8}--(?:0430|1030|1430|2030|manual(?:[a-z0-9]{6})?)$/;
const ACCOUNT=/^[A-Za-z0-9_.-]{1,55}$/;
function eq(f,field){return f?.field===field&&f.op==="==";}
export function isWriterPriority(role,operation,body){
  if(role==="relay")return true;
  if(role!=="source"||!body)return false;
  if(operation==="query"){
    if(body.collectionPath!==PACKETS||body.shadow===true||body.count===true||body.after!==undefined||(body.offset??0)!==0||(body.orders??[]).length!==0)return false;
    const f=body.filters??[];
    return (body.limit===7&&f.length===1&&eq(f[0],"writerRoutineRunId")&&typeof f[0].value==="string"&&RUN.test(f[0].value))
      || (body.limit===1&&f.length===2&&eq(f[0],"workAccountId")&&typeof f[0].value==="string"&&ACCOUNT.test(f[0].value)&&f[1].field==="status"&&f[1].op==="in"&&JSON.stringify(f[1].value)===JSON.stringify(["ready_for_harness","processing"]));
  }
  if(operation!=="commit"||body.mutations?.length!==1)return false;
  const m=body.mutations[0];
  if(m.path!==PACKETS||m.op!=="set"||m.expectedRevision!==null)return false;
  try{
    const p=JSON.parse(m.payload),w=p.lightweightWriterPacket;
    if(p.status!=="ready_for_harness"||p.sourceMode!=="lightweight"||p.staged_by!=="chatgpt-routine-worker"||typeof p.writerRoutineRunId!=="string"||!RUN.test(p.writerRoutineRunId)||typeof p.workAccountId!=="string"||!ACCOUNT.test(p.workAccountId)||!w||w.schemaVersion!==1||w.accountId!==p.workAccountId||w.runId!==m.id||!Number.isSafeInteger(w.characterVersion)||w.characterVersion<1||!Array.isArray(w.drafts)||w.drafts.length<1||w.drafts.length>5||!w.drafts.every(d=>typeof d?.text==="string"&&d.text.length>=1&&d.text.length<=500))return false;
    const expected="lw-"+p.writerRoutineRunId.split("--")[1]+"-"+p.writerRoutineRunId.split("--")[2]+"-"+p.workAccountId.replaceAll(".","-");
    return m.id===expected;
  }catch{return false;}
}
