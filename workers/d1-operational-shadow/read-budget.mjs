// Admission is shared across non-publisher generic data roles. The reserve
// protects concurrent requests; it is not an engine-enforced per-query limit.
// Failed/unknown outcomes burn their reservation. Never retry a hard quota.
export const DAILY_LIMIT=400000;
export const RESERVE_ROWS=50000;
// Small, collection-scoped metadata requests do not compete for a broad
// 50k reservation. These are conservative estimates, not SQL scan limits.
// Unclassified/bulk requests retain the existing broad reservation.
export const SMALL_RESERVE_ROWS=5000;
export const WRITER_STAGE_RESERVE_ROWS=10000;
// General workloads cannot consume the final 150k of protected headroom.
// A shared ledger still enforces the same total DAILY_LIMIT for all lanes.
export const GENERAL_LIMIT=250000;
export function isBudgeted(role,operation,path){
  if(role==="scheduler"||role==="refresh")return false;
  // Point lookups are cheap and native publisher endpoints do not use this
  // module. Keep operational inventory accessible even when research pauses.
  if(operation==="get")return false;
  return !(operation==="query"&&(path==="accounts"||path==="drafts"));
}
const smallPath=path=>typeof path==="string"&&(
  ["strategy_preparation","operator_contexts","tips"].includes(path)||
  /^strategy_preparation\/[^/]+\/tactical_studies$/.test(path)||
  /^accounts\/[^/]+\/tips$/.test(path));
// The production account/date indexes serve this exact query shape. Only
// bounded pages of a single account's dated, lightweight Writer batch qualify.
// Old/non-Writer batches and arbitrary historical searches remain broad.
function smallTrackedBatchQuery(b){
  if(b.collectionPath!=="posts"||b.count===true||b.after!==undefined||
    !Number.isInteger(b.limit)||b.limit<1||b.limit>200||
    !Number.isInteger(b.offset??0)||(b.offset??0)<0||(b.offset??0)>200||
    !Array.isArray(b.filters)||b.filters.length!==3||
    !Array.isArray(b.orders)||b.orders.length!==1||
    b.orders[0].field!=="created_at"||b.orders[0].direction!=="asc")return false;
  const account=b.filters.find(f=>f.field==="account_id"&&f.op==="==");
  const batch=b.filters.find(f=>f.field==="draft_provenance.batchId"&&f.op==="==");
  const since=b.filters.find(f=>f.field==="created_at"&&f.op===">=");
  if(typeof account?.value!=="string"||typeof batch?.value!=="string"||
     typeof since?.value!=="string")return false;
  const m=/^lw-(\d{4})(\d{2})(\d{2})-(?:0430|1030|1430|2030|manual(?:[a-z0-9]{6})?)-(.+)$/.exec(batch.value);
  if(!m||m[4]!==account.value.replaceAll(".","-"))return false;
  const start=Date.parse(m[1]+"-"+m[2]+"-"+m[3]+"T00:00:00+09:00");
  return Number.isFinite(start)&&since.value===new Date(start).toISOString();
}
// Fixed-age candidates use a six-hour window padded by +/-14h and one
// second on each side for legacy timezone spellings. Both live branches
// have the date indexes (0015 plus idx_data_created). Restrict the small
// reservation to the actual paginated capture shape, never broad history.
function smallSnapshotWindowQuery(b){
  if(b.collectionPath!=="posts"||b.count===true||b.after!==undefined||
    !Number.isInteger(b.limit)||b.limit<1||b.limit>200||
    !Number.isInteger(b.offset??0)||(b.offset??0)<0||(b.offset??0)>400||
    !Array.isArray(b.filters)||b.filters.length!==2||
    !Array.isArray(b.orders)||b.orders.length!==1||
    b.orders[0].field!=="created_at"||b.orders[0].direction!=="asc")return false;
  const from=b.filters.find(f=>f.field==="created_at"&&f.op===">=")?.value;
  const until=b.filters.find(f=>f.field==="created_at"&&f.op==="<")?.value;
  if(typeof from!=="string"||typeof until!=="string")return false;
  const a=Date.parse(from),z=Date.parse(until);
  return Number.isFinite(a)&&Number.isFinite(z)&&
    from===new Date(a).toISOString()&&until===new Date(z).toISOString()&&
    z-a===34*3_600_000+2000;
}
const smallCheckPath=p=>smallPath(p)||p==="accounts";
// Idempotency receipts use an indexed document key; never classify a query of
// the whole agent_operations collection as small.
function smallOperationCommit(b){
  if(!Array.isArray(b.mutations)||b.mutations.length!==1||
     b.mutations[0].path!=="agent_operations"||
     !/^[a-f0-9]{64}$/.test(b.mutations[0].id??"")||
     b.mutations[0].op!=="set")return false;
  return Array.isArray(b.checks?.collections)&&b.checks.collections.length<=1&&
    b.checks.collections.every(c=>c.path==="agent_operations")&&
    Array.isArray(b.checks?.documents)&&b.checks.documents.length<=1&&
    b.checks.documents.every(c=>c.path==="agent_operations"&&c.id===b.mutations[0].id);
}
// Relay already owns the protected lane. Narrow only its exact lightweight
// packet claim/save commits; failed/unknown outcomes remain fully charged.
// Large, strict Harness, delete and unrelated mutations retain 50k.
function smallLightweightRelayCommit(b){
  if(!Array.isArray(b.mutations)||b.mutations.length<1||b.mutations.length>6||
    !Array.isArray(b.checks?.collections)||b.checks.collections.length>4||
    !Array.isArray(b.checks?.documents)||b.checks.documents.length>500)return false;
  const paths=["accounts","posts","drafts","buzz_fallback_packets"];
  if(!b.checks.collections.every(c=>paths.includes(c.path))||
    !b.checks.documents.every(c=>paths.includes(c.path)))return false;
  const packetMutations=b.mutations.filter(m=>m.path==="buzz_fallback_packets");
  if(packetMutations.length!==1)return false;
  const m=packetMutations[0];
  if(m.op!=="set"||typeof m.expectedRevision!=="string"||
    !/^lw-\d{8}-(?:0430|1030|1430|2030|manual(?:[a-z0-9]{6})?)-[A-Za-z0-9_-]{1,55}$/.test(m.id))return false;
  try{
    const p=JSON.parse(m.payload),w=p.lightweightWriterPacket;
    if(p.sourceMode!=="lightweight"||p.staged_by!=="chatgpt-routine-worker"||
      w?.schemaVersion!==1||w.runId!==m.id||w.accountId!==p.workAccountId||
      !Number.isInteger(w.characterVersion)||w.characterVersion<1||
      !Array.isArray(w.drafts)||w.drafts.length<1||w.drafts.length>5)return false;
    const ds=b.mutations.filter(x=>x!==m);
    if(p.status==="processing")return ds.length===0;
    if(!["completed","needs_attention"].includes(p.status)||ds.length>w.drafts.length)return false;
    if(p.status==="completed"&&ds.length===0)return false;
    return ds.every(d=>{
      if(d.path!=="drafts"||d.op!=="set"||d.expectedRevision!==null)return false;
      const x=JSON.parse(d.payload);
      return x.target_account_id===w.accountId&&x.character_version===w.characterVersion&&
        x.provenance?.batchId===m.id&&x.generatedBy==="agent-hq:lightweight"&&
        w.drafts.some(a=>typeof a.text==="string"&&a.text.trim()===x.text)&&
        x.status==="scheduled"&&!x.affiliate_product_id&&!x.owned_content_item_id;
    });
  }catch{return false;}
}
export function estimateReadReservation(role,operation,body,writerPriority=false){
  if(!body||body.shadow===true)return RESERVE_ROWS;
  // Writer priority is derived by the server from the existing exact staging
  // contract. Relay can execute broad historical reads, so it stays broad.
  if(role==="source"&&writerPriority)return WRITER_STAGE_RESERVE_ROWS;
  if(role==="relay"&&writerPriority&&operation==="commit"&&smallLightweightRelayCommit(body))return WRITER_STAGE_RESERVE_ROWS;
  if(operation==="query"&&(smallTrackedBatchQuery(body)||smallSnapshotWindowQuery(body)))return SMALL_RESERVE_ROWS;
  if(operation==="commit"&&smallOperationCommit(body))return SMALL_RESERVE_ROWS;
  if(operation==="query"&&smallPath(body.collectionPath)&&body.count!==true&&
     (body.limit??200)<=200&&(body.offset??0)<=200)return SMALL_RESERVE_ROWS;
  if(operation==="commit"&&Array.isArray(body.mutations)&&body.mutations.length>0&&
     body.mutations.length<=10&&body.mutations.every(m=>smallPath(m.path))&&
     Array.isArray(body.checks?.collections)&&body.checks.collections.length<=10&&
     body.checks.collections.every(c=>smallCheckPath(c.path))&&
     Array.isArray(body.checks?.documents)&&body.checks.documents.length<=20&&
     body.checks.documents.every(c=>smallCheckPath(c.path)))return SMALL_RESERVE_ROWS;
  return RESERVE_ROWS;
}
export async function reserveReadBudget(db,now=new Date(),writerPriority=false,amount=RESERVE_ROWS){
  if(![SMALL_RESERVE_ROWS,WRITER_STAGE_RESERVE_ROWS,RESERVE_ROWS].includes(amount))throw Error("invalid_read_reservation");

  const day=now.toISOString().slice(0,10);
  const r=await db.prepare(`INSERT INTO data_read_budget(quota_day,charged_rows,admitted_requests)
    VALUES(?,?,1) ON CONFLICT(quota_day) DO UPDATE SET
    charged_rows=charged_rows+excluded.charged_rows,admitted_requests=admitted_requests+1
    WHERE charged_rows+excluded.charged_rows<=?`).bind(day,amount,writerPriority?DAILY_LIMIT:GENERAL_LIMIT).run();
  return r.meta?.changes===1?{day,amount}:null;
}
export function batchUsage(results){
  const sum=key=>results.every(r=>Number.isSafeInteger(r.meta?.[key])&&r.meta[key]>=0)?
    results.reduce((n,r)=>n+r.meta[key],0):null;
  return {rowsRead:sum("rows_read"),rowsWritten:sum("rows_written")};
}
export function budgetDiagnostic(event,reservation,reason,scope={}){
  // Never include request payloads, document IDs, tokens or raw errors.
  console.warn(JSON.stringify({event,reason,quotaDay:reservation.day,
    reservationRows:reservation.amount,role:scope.role??null,
    operation:scope.operation??null,writerPriority:scope.writerPriority??null}));
}
export function budgetDenied(now,reservationRows,writerPriority){
  const day=now.toISOString().slice(0,10);
  return {error:"data_read_budget_exhausted",reservationRows,writerPriority,
    quotaDay:day,resetAt:new Date(Date.parse(day+"T00:00:00Z")+86400000).toISOString(),
    providerQuotaVerified:false};
}
export async function settleReadBudget(db,reservation,usage,scope={}){
  if(!reservation)return;
  if(!Number.isSafeInteger(usage.rowsRead)||usage.rowsRead<0){
    budgetDiagnostic("d1_budget_reservation_retained",reservation,"usage_unavailable",scope);
    return;
  }
  // A small allowance covers admission/control/settlement statements. Charge
  // actual overrun rather than clipping it; future requests then fail closed.
  // Minimum charge bounds the number of metering writes as well as reads.
  const delta=Math.max(200,usage.rowsRead+20)-reservation.amount;
  try{
    const result=await db.prepare("UPDATE data_read_budget SET charged_rows=charged_rows+? WHERE quota_day=? AND charged_rows>=?").bind(delta,reservation.day,reservation.amount).run();
    if(result.meta?.changes!==1)
      budgetDiagnostic("d1_budget_settlement_unconfirmed",reservation,"update_not_confirmed",scope);
  }catch{
    // Never turn a successfully committed business transaction into a retry.
    // Do not attempt a second adjustment: the first may have committed.
    budgetDiagnostic("d1_budget_settlement_unconfirmed",reservation,"update_failed_or_unknown",scope);
  }
}
export function emitUsage(role,operation,path,usage){
  console.log(JSON.stringify({event:"d1_data_usage",role,operation,collection:typeof path==="string"?path.split("/")[0]:null,...usage}));
}

/** Read-only application admission state, not provider billing or actual rows. */
export async function readBudgetStatus(db,now=new Date()){
  const day=now.toISOString().slice(0,10);
  const row=await db.prepare("SELECT charged_rows,admitted_requests FROM data_read_budget WHERE quota_day=?").bind(day).first();
  const charged=row?.charged_rows??0, requests=row?.admitted_requests??0;
  if(!Number.isSafeInteger(charged)||charged<0||!Number.isSafeInteger(requests)||requests<0)throw Error("invalid_read_budget_state");
  const remaining=Math.max(0,DAILY_LIMIT-charged);
  const generalRemaining=Math.max(0,GENERAL_LIMIT-charged);
  return {quotaDay:day,chargedRows:charged,admittedRequests:requests,limit:DAILY_LIMIT,reservationRows:RESERVE_ROWS,smallReservationRows:SMALL_RESERVE_ROWS,writerStageReservationRows:WRITER_STAGE_RESERVE_ROWS,remainingRows:remaining,canAdmit:generalRemaining>=RESERVE_ROWS,smallCanAdmit:generalRemaining>=SMALL_RESERVE_ROWS,generalLimit:GENERAL_LIMIT,generalRemainingRows:generalRemaining,writerCanAdmit:remaining>=RESERVE_ROWS,writerStageCanAdmit:remaining>=WRITER_STAGE_RESERVE_ROWS,resetAt:new Date(Date.parse(day+"T00:00:00Z")+86400000).toISOString(),providerQuotaVerified:false};
}
