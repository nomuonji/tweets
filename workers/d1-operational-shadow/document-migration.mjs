import {reconciliationEndpoint} from "./reconciliation.mjs";
// Scoped migration workload only. No arbitrary SQL, no publication, no secret readback.
const response=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff"}});
const prep=(db,sql,...args)=>db.prepare(sql).bind(...args);
const first=async(db,sql,...args)=>prep(db,sql,...args).first();
const MAX_BYTES=1400000;
const pacificDay=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/Los_Angeles",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const ID=/^[^/\x00-\x1f]{1,1500}$/u;
const pathOk=p=>typeof p==="string"&&p.length<=6000&&p.split("/").length%2===1&&p.split("/").every(x=>ID.test(x));
const runOk=s=>typeof s==="string"&&/^[a-zA-Z0-9_.:-]{1,120}$/.test(s);
const dateOk=s=>typeof s==="string"&&s.length<=50&&Number.isFinite(Date.parse(s));
const enc=new TextEncoder();
async function hash(text){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(text))),x=>x.toString(16).padStart(2,"0")).join("");}
async function body(req){
  const raw=await req.text();
  if(enc.encode(raw).length>MAX_BYTES)throw Error("body_limit");
  return JSON.parse(raw);
}
export async function documentMigrationEndpoint(req,db,role){
  const path=new URL(req.url).pathname;
  if(path.startsWith("/v1/publisher/migration/reconcile/"))return reconciliationEndpoint(req,db,role);
  if(path==="/v1/publisher/migration/status"&&req.method==="GET"&&["source","validation","migration"].includes(role)){
    const r=await db.batch([
      db.prepare("SELECT collection_path,COUNT(*) AS count,SUM(length(payload_json)) AS bytes FROM document_shadow GROUP BY collection_path ORDER BY collection_path"),
      db.prepare("SELECT id,started_at,completed_at,status,source_count,verified_count,collection_count FROM document_migration_runs ORDER BY started_at DESC LIMIT 3"),
    ]);
    return response({collections:r[0].results,runs:r[1].results,authority:"shadow"});
  }
  if(path.endsWith("/coverage")&&req.method==="GET"&&role==="migration"){
    const r=await db.prepare("SELECT collection_path,COUNT(*) AS count,MAX(id) AS last_id FROM document_shadow GROUP BY collection_path").all();
    return response({items:r.results});
  }
  if(role!=="migration"||req.method!=="POST")return response({error:"forbidden"},403);
  try{
    const b=await body(req);
    if(!runOk(b.runId))return response({error:"invalid_run"},400);
    if(path.endsWith("/reserve-read-budget")){
      // One conservative migration allowance per Pacific quota day. Never grant
      // a second allowance on retry or workflow rerun; a crash burns the grant.
      const day=pacificDay();
      const result=await prep(db,"INSERT INTO document_migration_budget(quota_day,run_id,reserved_reads,reserved_at) VALUES(?,?,5000,?) ON CONFLICT DO NOTHING",day,b.runId,new Date().toISOString()).run();
      return response({granted:result.meta?.changes===1,quotaDay:day,reservedReads:5000});
    }
    if(path.endsWith("/begin")){
      await prep(db,"INSERT INTO document_migration_runs(id,started_at,status) VALUES(?,?,'running') ON CONFLICT(id) DO NOTHING",b.runId,new Date().toISOString()).run();
      return response({ok:true});
    }
    const state=await first(db,"SELECT status FROM document_migration_runs WHERE id=?",b.runId);
    if(!state||state.status!=="running")return response({error:"run_not_open"},409);
    if(path.endsWith("/page")){
      if(!pathOk(b.collection)||!runOk(b.pageId)||!Array.isArray(b.rows)||b.rows.length<1||b.rows.length>200)return response({error:"invalid_page"},400);
      const ids=new Set();
      for(const row of b.rows){
        if(!row||typeof row.id!=="string"||!ID.test(row.id)||ids.has(row.id)||typeof row.payload!=="string"||!dateOk(row.updated)||!dateOk(row.created)||!(/^[0-9a-f]{64}$/.test(row.hash))||await hash(row.payload)!==row.hash)return response({error:"invalid_row"},400);
        JSON.parse(row.payload);ids.add(row.id);
      }
      const previous=await first(db,"SELECT source_count,verified_count FROM document_migration_pages WHERE run_id=? AND collection_path=? AND page_id=?",b.runId,b.collection,b.pageId);
      if(previous)return response({ok:true,replayed:true,verified:previous.verified_count});
      // Atomic conditional upsert and audit record. Newer source revisions are
      // preserved; never pretend a different revision is a verified copy.
      const sql=`INSERT INTO document_shadow(collection_path,id,payload_json,payload_sha256,source_update_time,source_create_time)
        SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.payload'),json_extract(value,'$.hash'),json_extract(value,'$.updated'),json_extract(value,'$.created')
        FROM json_each(?) WHERE 1 ON CONFLICT(collection_path,id) DO UPDATE SET payload_json=excluded.payload_json,payload_sha256=excluded.payload_sha256,source_update_time=excluded.source_update_time,source_create_time=excluded.source_create_time
        WHERE excluded.source_update_time>document_shadow.source_update_time`;
      const data=JSON.stringify(b.rows);
      const results=await db.batch([
        prep(db,sql,b.collection,data),
        prep(db,`SELECT COUNT(*) AS verified FROM json_each(?) j JOIN document_shadow d ON d.collection_path=? AND d.id=json_extract(j.value,'$.id') AND d.payload_sha256=json_extract(j.value,'$.hash') AND d.payload_json=json_extract(j.value,'$.payload') AND d.source_update_time=json_extract(j.value,'$.updated') AND d.source_create_time=json_extract(j.value,'$.created')`,data,b.collection),
      ]);
      const verified=Number(results[1].results[0].verified);
      if(verified!==b.rows.length)return response({error:"source_revision_or_hash_mismatch",verified},409);
      await prep(db,"INSERT INTO document_migration_pages VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING",b.runId,b.collection,b.pageId,new Date().toISOString(),b.rows.length,verified).run();
      return response({ok:true,verified,rowsWritten:results[0].meta?.rows_written??null});
    }
    if(path.endsWith("/collection")){
      if(!pathOk(b.collection)||!Number.isSafeInteger(b.count)||b.count<0)return response({error:"invalid_manifest"},400);
      const totals=await first(db,"SELECT COALESCE(SUM(source_count),0) AS source,COALESCE(SUM(verified_count),0) AS verified FROM document_migration_pages WHERE run_id=? AND collection_path=?",b.runId,b.collection);
      if(totals.source!==b.count||totals.verified!==b.count)return response({error:"manifest_mismatch"},409);
      await prep(db,"INSERT INTO document_migration_manifest VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING",b.runId,b.collection,b.count,b.count,new Date().toISOString()).run();
      return response({ok:true});
    }
    if(path.endsWith("/abort")){
      // Finalize a partial run from receipts, even if a page was copied just
      // before a source outage and its collection manifest was not created.
      const totals=await first(db,"SELECT COUNT(DISTINCT collection_path) AS collections,COALESCE(SUM(source_count),0) AS source,COALESCE(SUM(verified_count),0) AS verified FROM document_migration_pages WHERE run_id=?",b.runId);
      const reason=typeof b.reason==="string"&&/^[a-z0-9_]{1,120}$/.test(b.reason)?b.reason:"migration_interrupted";
      await prep(db,"UPDATE document_migration_runs SET completed_at=?,status='partial',source_count=?,verified_count=?,collection_count=?,detail_json=? WHERE id=? AND status='running'",new Date().toISOString(),totals.source,totals.verified,totals.collections,JSON.stringify({scope:"shadow",reason}),b.runId).run();
      return response({ok:true,status:"partial",verified:totals.verified});
    }
    if(path.endsWith("/finish")){
      if(!["verified","partial"].includes(b.status)||!Number.isSafeInteger(b.collections)||!Number.isSafeInteger(b.count))return response({error:"invalid_finish"},400);
      const t=await first(db,"SELECT COUNT(*) AS collections,COALESCE(SUM(source_count),0) AS source,COALESCE(SUM(verified_count),0) AS verified FROM document_migration_manifest WHERE run_id=?",b.runId);
      if(t.collections!==b.collections||t.source!==b.count||t.verified!==b.count)return response({error:"run_manifest_mismatch"},409);
      await prep(db,"UPDATE document_migration_runs SET completed_at=?,status=?,source_count=?,verified_count=?,collection_count=?,detail_json=? WHERE id=? AND status='running'",new Date().toISOString(),b.status,t.source,t.verified,t.collections,JSON.stringify({scope:b.scope??"unknown",reason:b.reason??null}),b.runId).run();
      return response({ok:true,collections:t.collections,count:t.verified,status:b.status});
    }
    return response({error:"not_found"},404);
  }catch(e){
    // Do not expose raw errors (may contain data); distinguish quota and
    // capacity from other failures so the runner does not retry a hard limit.
    const message=String(e?.message??"");
    const kind=/quota|daily limit|rows (read|written) limit/i.test(message)?"migration_d1_quota":/too (large|big|many)|SQLITE_TOOBIG|statement length/i.test(message)?"migration_d1_size_limit":"migration_validation_or_storage_error";
    return response({error:kind},kind==="migration_d1_quota"?429:kind==="migration_d1_size_limit"?413:503);
  }
}
