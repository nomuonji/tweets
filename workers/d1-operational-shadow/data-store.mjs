import {compileDocumentQuery,pathOk,idOk} from "./document-query.mjs";
import {isWriterPriority} from "./writer-budget-priority.mjs";
import {isBudgeted,estimateReadReservation,reserveReadBudget,settleReadBudget,batchUsage,emitUsage,readBudgetStatus,budgetDiagnostic,budgetDenied} from "./read-budget.mjs";
const reply=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff"}});
const prep=(db,sql,...args)=>db.prepare(sql).bind(...args);
const first=async(db,sql,...args)=>prep(db,sql,...args).first();
const ID=/^[a-zA-Z0-9_.:-]{1,120}$/;
const enc=new TextEncoder();
async function digest(s){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(s))),x=>x.toString(16).padStart(2,"0")).join("");}
async function parse(req){const text=await req.text();if(enc.encode(text).length>1300000)throw Error("body_limit");return JSON.parse(text);}
// Optimistic narrow window for exact recent-post queries. Returning a full
// page proves it contains the globally newest N. Otherwise execute the
// original query (never return a partial history as the full sample).
export function recentPostWindow(b,now=new Date()){
  if(b.shadow===true||b.collectionPath!=="posts"||b.count===true||b.after!==undefined||
     (b.offset??0)!==0||!Number.isInteger(b.limit)||b.limit<1||b.limit>200||
     !Array.isArray(b.filters)||b.filters.length<2||b.filters.length>3||
     !Array.isArray(b.orders)||b.orders.length!==1||
     b.orders[0].field!=="created_at"||b.orders[0].direction!=="desc")return null;
  const account=b.filters.find(f=>f.field==="account_id"&&f.op==="=="&&typeof f.value==="string");
  const date=b.filters.find(f=>f.field==="created_at"&&f.op===">="&&f.value==="1970-01-01T00:00:00Z");
  if(!account||!date||b.filters.some(f=>f!==account&&f!==date&&
    !(f.field==="character_version"&&f.op==="=="&&Number.isSafeInteger(f.value))))return null;
  const since=new Date(now.getTime()-60*86400000).toISOString().slice(0,10)+"T00:00:00Z";
  return {...b,filters:b.filters.map(f=>f===date?{...f,value:since}:f)};
}
// Same revision probes as migration 0011, but read-only transactions do not
// need a guard row, projection triggers, or a durable mutation receipt.
// A single SELECT validates all observations at the same SQLite snapshot.
export const READ_ONLY_CHECK_SQL=`SELECT CASE WHEN EXISTS(SELECT 1 FROM data_store_control WHERE id=1 AND mode='active' AND epoch=?)
 AND NOT EXISTS(SELECT 1 FROM json_each(?,'$.collections') c WHERE
 COALESCE((SELECT generation FROM data_collection_versions WHERE collection_path=json_extract(c.value,'$.path')),0)<>json_extract(c.value,'$.generation'))
 AND NOT EXISTS(SELECT 1 FROM json_each(?,'$.documents') c WHERE
 (CASE json_extract(c.value,'$.path')
 WHEN 'accounts' THEN (SELECT COALESCE(d.revision,s.source_update_time,a.source_revision)
   FROM publisher_accounts a
   LEFT JOIN data_documents d ON d.collection_path='accounts' AND d.id=a.id
   LEFT JOIN document_shadow s ON s.collection_path='accounts' AND s.id=a.id
   WHERE a.id=json_extract(c.value,'$.id'))
 WHEN 'drafts' THEN (SELECT source_revision||':'||state FROM publisher_drafts
   WHERE id=json_extract(c.value,'$.id') AND state NOT IN ('published','cancelled'))
 ELSE COALESCE(
   (SELECT revision FROM data_documents WHERE collection_path=json_extract(c.value,'$.path') AND id=json_extract(c.value,'$.id')),
   (SELECT s.source_update_time FROM document_shadow s WHERE s.collection_path=json_extract(c.value,'$.path') AND s.id=json_extract(c.value,'$.id')
    AND NOT EXISTS(SELECT 1 FROM data_deleted_documents t WHERE t.collection_path=s.collection_path AND t.id=s.id)))
 END) IS NOT json_extract(c.value,'$.revision')) THEN 1 ELSE 0 END AS ok`;
export async function dataEndpoint(req,db,role){
  if(!["source","scheduler","migration","validation","data","relay","refresh"].includes(role))return reply({error:"forbidden"},403);
  const path=new URL(req.url).pathname;
  let outstandingReservation=null, budgetScope={role};
  try{
    const control=await first(db,"SELECT mode,epoch FROM data_store_control WHERE id=1");
    if(path.endsWith("/status")&&req.method==="GET")return reply({control});
    if(path.endsWith("/budget-status")&&req.method==="GET")return reply({budget:await readBudgetStatus(db)});
    if(req.method!=="POST")return reply({error:"method_not_allowed"},405);
    const b=await parse(req);
    if(path.endsWith("/query")){
      if(!["source","scheduler","validation","migration","data","relay","refresh"].includes(role))return reply({error:"forbidden"},403);
      const shadow=b.shadow===true;
      if(!shadow&&control.mode!=="active")return reply({error:"data_store_not_active"},409);
      // Only validation/migration can inspect the incomplete shadow through
      // this generic endpoint; the application's active query path never falls back.
      if(shadow&&!["validation","migration"].includes(role))return reply({error:"forbidden"},403);
      const q=compileDocumentQuery(b,shadow?"document_shadow":"data_live_documents");
      const budgeted=isBudgeted(role,"query",b.collectionPath);
      const writerPriority=isWriterPriority(role,"query",b);
      const reservationRows=estimateReadReservation(role,"query",b,writerPriority);
      const admissionAt=new Date();
      budgetScope={role,operation:"query",writerPriority};
      const reservation=budgeted?await reserveReadBudget(db,admissionAt,writerPriority,reservationRows):null;
      if(budgeted&&!reservation)return reply(budgetDenied(admissionAt,reservationRows,writerPriority),429);
      outstandingReservation=reservation;
      const run=compiled=>db.batch([prep(db,"SELECT COALESCE((SELECT generation FROM data_collection_versions WHERE collection_path=?),0) AS generation",b.collectionPath),prep(db,compiled.sql,...compiled.params)]);
      const narrow=recentPostWindow(b);
      let results=await run(narrow?compileDocumentQuery(narrow,"data_live_documents"):q);
      let allResults=results;
      if(narrow&&results[1].results.length<b.limit&&
        (b.expectedGeneration===undefined||b.expectedGeneration===results[0].results[0].generation)){
        results=await run(q);
        allResults=[...allResults,...results];
      }
      const usage=batchUsage(allResults);
      emitUsage(role,"query",b.collectionPath,usage);
      await settleReadBudget(db,reservation,usage,budgetScope);
      outstandingReservation=null;
      const generation=results[0].results[0].generation;
      if(b.expectedGeneration!==undefined&&b.expectedGeneration!==generation)return reply({error:"data_query_changed"},409);
      return reply({authority:shadow?"shadow":"d1",generation,rows:results[1].results,order:q.order,rowsRead:usage.rowsRead});
    }
    if(path.endsWith("/get")){
      if(control.mode!=="active"||!pathOk(b.collectionPath)||!idOk(b.id))return reply({error:"invalid_or_inactive"},409);
      const result=await db.batch([prep(db,"SELECT COALESCE((SELECT generation FROM data_collection_versions WHERE collection_path=?),0) AS generation",b.collectionPath),prep(db,"SELECT id,payload_json,revision,created_at,updated_at FROM data_live_documents WHERE collection_path=? AND id=?",b.collectionPath,b.id)]);
      emitUsage(role,"get",b.collectionPath,batchUsage(result));
      return reply({generation:result[0].results[0].generation,row:result[1].results[0]??null});
    }
    if(path.endsWith("/commit")&&["source","scheduler","data","relay","refresh"].includes(role)){
      if(control.mode!=="active"||!ID.test(b.id??"")||b.epoch!==control.epoch||!b.checks||!Array.isArray(b.checks.collections)||!Array.isArray(b.checks.documents)||!Array.isArray(b.mutations)||b.mutations.length>400||b.checks.collections.length>100||b.checks.documents.length>1000)return reply({error:"invalid_commit"},400);
      for(const c of b.checks.collections)if(!pathOk(c.path)||!Number.isSafeInteger(c.generation)||c.generation<0)return reply({error:"invalid_check"},400);
      for(const c of b.checks.documents)if(!pathOk(c.path)||!idOk(c.id)||(c.revision!==null&&typeof c.revision!=="string"))return reply({error:"invalid_check"},400);
      const ids=new Set();
      for(const m of b.mutations){
        const key=m.path+"/"+m.id;
        if(!pathOk(m.path)||!idOk(m.id)||ids.has(key)||!["set","delete"].includes(m.op)||(m.expectedRevision!==null&&typeof m.expectedRevision!=="string"))return reply({error:"invalid_mutation"},400);
        if(m.op==="set"&&(typeof m.payload!=="string"||typeof m.createdAt!=="string"||!Number.isFinite(Date.parse(m.createdAt))))return reply({error:"invalid_payload"},400);
        if(m.op==="set"){const obj=JSON.parse(m.payload);if(!obj||typeof obj!=="object"||Array.isArray(obj))return reply({error:"invalid_payload"},400);}
        ids.add(key);
      }
      const hash=await digest(JSON.stringify({epoch:b.epoch,checks:b.checks,mutations:b.mutations}));
      const prior=await first(db,"SELECT digest FROM data_commit_receipts WHERE id=?",b.id);
      if(prior)return reply({ok:prior.digest===hash,replayed:true},prior.digest===hash?200:409);
      const mutations=JSON.stringify(b.mutations),checks=JSON.stringify(b.checks),now=new Date().toISOString();
      const budgeted=isBudgeted(role,"commit");
      const writerPriority=isWriterPriority(role,"commit",b);
      const reservationRows=estimateReadReservation(role,"commit",b,writerPriority);
      const admissionAt=new Date();
      budgetScope={role,operation:"commit",writerPriority};
      const reservation=budgeted?await reserveReadBudget(db,admissionAt,writerPriority,reservationRows):null;
      if(budgeted&&!reservation)return reply(budgetDenied(admissionAt,reservationRows,writerPriority),429);
      outstandingReservation=reservation;
      if(b.mutations.length===0){
        const results=await db.batch([prep(db,READ_ONLY_CHECK_SQL,b.epoch,checks,checks)]);
        const usage=batchUsage(results);
        emitUsage(role,"validate",null,usage);
        await settleReadBudget(db,reservation,usage,budgetScope);
        outstandingReservation=null;
        return results[0].results[0]?.ok===1?reply({ok:true,readOnly:true,updatedAt:now}):reply({error:"data_conflict"},409);
      }
      const results=await db.batch([
        prep(db,"INSERT INTO data_commit_guards VALUES(?,?,?,?)",b.id,b.epoch,checks,mutations),
        // Do not scan the overlay on ordinary set-only commits. Explicit
        // deletes probe the composite primary key rather than the entire table.
        ...(b.mutations.some(m=>m.op==="delete"&&m.path!=="drafts")?[prep(db,`DELETE FROM data_documents WHERE (collection_path,id) IN (SELECT json_extract(value,'$.path'),json_extract(value,'$.id') FROM json_each(?) WHERE json_extract(value,'$.op')='delete' AND json_extract(value,'$.path')<>'drafts')`,mutations)]:[]),
        prep(db,`INSERT INTO data_documents(collection_path,id,payload_json,revision,created_at,updated_at)
          SELECT json_extract(value,'$.path'),json_extract(value,'$.id'),json_extract(value,'$.payload'),?,json_extract(value,'$.createdAt'),? FROM json_each(?) WHERE json_extract(value,'$.op')='set' AND json_extract(value,'$.path')<>'drafts'
          ON CONFLICT(collection_path,id) DO UPDATE SET payload_json=excluded.payload_json,revision=excluded.revision,updated_at=excluded.updated_at`,b.id,now,mutations),
        prep(db,"INSERT INTO data_commit_receipts VALUES(?,?,?,?,?)",b.id,hash,b.epoch,now,b.mutations.length),
        prep(db,"DELETE FROM data_commit_guards WHERE id=?",b.id),
      ]);
      const usage=batchUsage(results);
      emitUsage(role,"commit",null,usage);
      await settleReadBudget(db,reservation,usage,budgetScope);
      outstandingReservation=null;
      return reply({ok:true,revision:b.id,updatedAt:now});
    }
    return reply({error:"not_found"},404);
  }catch(e){
    const message=String(e?.message??"");
    const providerQuota=/quota|daily (?:row |read |write )?limit|rows? (?:read|written) limit|free tier daily/i.test(message);
    const conflict=/data_transaction_conflict|data_operational_projection_not_ready|UNIQUE constraint/.test(message);
    if(outstandingReservation)budgetDiagnostic("d1_budget_reservation_retained",outstandingReservation,
      providerQuota?"provider_quota":conflict?"transaction_conflict":"execution_failed_or_unknown",budgetScope);
    if(providerQuota)return reply({error:"data_provider_quota_exhausted"},429);
    return reply({error:conflict?"data_conflict":"data_store_unavailable"},conflict?409:503);
  }
}
