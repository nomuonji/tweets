import {compileDocumentQuery,pathOk,idOk} from "./document-query.mjs";
import {isWriterPriority} from "./writer-budget-priority.mjs";
import {isBudgeted,estimateReadReservation,reserveReadBudget,settleReadBudget,batchUsage,emitUsage,readBudgetStatus} from "./read-budget.mjs";
const reply=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff"}});
const prep=(db,sql,...args)=>db.prepare(sql).bind(...args);
const first=async(db,sql,...args)=>prep(db,sql,...args).first();
const ID=/^[a-zA-Z0-9_.:-]{1,120}$/;
const enc=new TextEncoder();
async function digest(s){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(s))),x=>x.toString(16).padStart(2,"0")).join("");}
async function parse(req){const text=await req.text();if(enc.encode(text).length>1300000)throw Error("body_limit");return JSON.parse(text);}
export async function dataEndpoint(req,db,role){
  if(!["source","scheduler","migration","validation","data","relay","refresh"].includes(role))return reply({error:"forbidden"},403);
  const path=new URL(req.url).pathname;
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
      const reservation=budgeted?await reserveReadBudget(db,new Date(),writerPriority,reservationRows):null;
      if(budgeted&&!reservation)return reply({error:"data_read_budget_exhausted",reservationRows,writerPriority},429);
      const results=await db.batch([prep(db,"SELECT COALESCE((SELECT generation FROM data_collection_versions WHERE collection_path=?),0) AS generation",b.collectionPath),prep(db,q.sql,...q.params)]);
      const usage=batchUsage(results);
      emitUsage(role,"query",b.collectionPath,usage);
      await settleReadBudget(db,reservation,usage);
      const generation=results[0].results[0].generation;
      if(b.expectedGeneration!==undefined&&b.expectedGeneration!==generation)return reply({error:"data_query_changed"},409);
      return reply({authority:shadow?"shadow":"d1",generation,rows:results[1].results,order:q.order,rowsRead:results[1].meta?.rows_read??null});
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
      const reservation=budgeted?await reserveReadBudget(db,new Date(),writerPriority,reservationRows):null;
      if(budgeted&&!reservation)return reply({error:"data_read_budget_exhausted",reservationRows,writerPriority},429);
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
      await settleReadBudget(db,reservation,usage);
      return reply({ok:true,revision:b.id,updatedAt:now});
    }
    return reply({error:"not_found"},404);
  }catch(e){
    const message=String(e?.message??"");
    if(/quota|daily (?:row |read |write )?limit|rows? (?:read|written) limit|free tier daily/i.test(message))return reply({error:"data_provider_quota_exhausted"},429);
    return reply({error:/data_transaction_conflict|data_operational_projection_not_ready|UNIQUE constraint/.test(message)?"data_conflict":"data_store_unavailable"},/data_transaction_conflict|data_operational_projection_not_ready|UNIQUE constraint/.test(message)?409:503);
  }
}
