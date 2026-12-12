// Private migration-only evidence ingress; never writes live data.
const reply=(v,s=200)=>Response.json(v,{status:s,headers:{"Cache-Control":"no-store, private"}});
const prep=(db,s,...p)=>db.prepare(s).bind(...p);
const first=(db,s,...p)=>prep(db,s,...p).first();
const validSegment=s=>typeof s==="string"&&s.length>0&&s.length<=1500&&!/[\/\x00-\x1f]/u.test(s)&&s!=="."&&s!=="..";
const validPath=(kind,p)=>typeof p==="string"&&p.length<=6000&&(kind==="parent"&&p===""||p.split("/").every(validSegment)&&p.split("/").length%2===(kind==="parent"?0:1));
const validCursor=c=>typeof c==="string"&&c.length<=16000;
const validHash=h=>typeof h==="string"&&/^[a-f0-9]{64}$/.test(h);
const validRevision=r=>typeof r==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{9}Z$/.test(r)&&Number.isFinite(Date.parse(r));
const pacificDay=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/Los_Angeles",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const hex=async x=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(x))),v=>v.toString(16).padStart(2,"0")).join("");
export const STAGE_SQL=`INSERT INTO reconciliation_source
 (collection_path,id,source_revision,source_created,source_sha256,baseline_revision,baseline_sha256,overlay_revision,tombstone_revision,publisher_state,observed_at)
 SELECT ?,json_extract(j.value,'$.id'),json_extract(j.value,'$.revision'),json_extract(j.value,'$.created'),json_extract(j.value,'$.hash'),
 s.source_update_time,s.payload_sha256,d.revision,t.revision,
 CASE WHEN ?='accounts' THEN (SELECT 'account' FROM publisher_accounts WHERE id=json_extract(j.value,'$.id'))
 WHEN ?='drafts' THEN (SELECT state FROM publisher_drafts WHERE id=json_extract(j.value,'$.id'))
 WHEN ?='posts' THEN (SELECT 'receipt' FROM publisher_receipts WHERE id=json_extract(j.value,'$.id')) END,?
 FROM json_each(?) j
 LEFT JOIN document_shadow s ON s.collection_path=? AND s.id=json_extract(j.value,'$.id')
 LEFT JOIN data_documents d ON d.collection_path=? AND d.id=json_extract(j.value,'$.id')
 LEFT JOIN data_deleted_documents t ON t.collection_path=? AND t.id=json_extract(j.value,'$.id')
 WHERE 1 ON CONFLICT(collection_path,id) DO NOTHING`;
export const ABSENT_SQL=`INSERT OR IGNORE INTO reconciliation_absent
 SELECT s.collection_path,s.id,s.source_update_time,s.payload_sha256,?
 FROM document_shadow s LEFT JOIN reconciliation_source r ON r.collection_path=s.collection_path AND r.id=s.id
 WHERE s.collection_path=? AND s.id>? AND s.id<=? AND (r.id IS NULL OR r.source_revision IS NULL)`;
export async function reconciliationEndpoint(req,db,role){
 if(role!=="migration"||req.method!=="POST")return reply({error:"forbidden"},403);
 try{
  const raw=await req.text();if(raw.length>200000)return reply({error:"body_limit"},413);
  const b=JSON.parse(raw);
  if(typeof b.runId!=="string"||!/^[a-zA-Z0-9_.:-]{1,120}$/.test(b.runId))return reply({error:"invalid_run"},400);
  const allowed=await first(db,"SELECT run_id FROM document_migration_budget WHERE quota_day=? AND run_id=?",pacificDay(),b.runId);
  if(!allowed)return reply({error:"reconciliation_budget_not_reserved"},409);
  const control=await first(db,"SELECT d.mode,c.parity_status FROM data_store_control d CROSS JOIN data_cutover c WHERE d.id=1 AND c.id=1");
  if(control?.mode!=="active"||control.parity_status!=="pending")return reply({error:"invalid_authority"},409);
  const path=new URL(req.url).pathname;
  if(path.endsWith("/next")){
   await prep(db,"INSERT OR IGNORE INTO reconciliation_init VALUES(1)").run();
   const root=await first(db,"SELECT kind,path,cursor FROM reconciliation_tasks WHERE kind='parent' AND path='' AND done=0");
   const task=root??await first(db,"SELECT kind,path,cursor FROM reconciliation_tasks WHERE done=0 ORDER BY kind,path LIMIT 1");
   return reply({task:task??null});
  }
  if(!path.endsWith("/page"))return reply({error:"not_found"},404);
  const {kind,collectionPath:p,cursor,nextCursor,done,items}=b;
  if(!["collection","parent","reverse"].includes(kind)||!validPath(kind,p)||!validCursor(cursor)||!validCursor(nextCursor)||typeof done!=="boolean"||(!done&&(!nextCursor||nextCursor===cursor))||!Array.isArray(items)||items.length>30)return reply({error:"invalid_page"},400);
  if(kind==="parent"&&(!items.every(validSegment)||new Set(items).size!==items.length))return reply({error:"invalid_collections"},400);
  if(kind==="collection"){
   const ids=new Set();
   for(const row of items){
    if(!row||Object.keys(row).sort().join(",")!=="created,hash,id,revision"||!validSegment(row.id)||ids.has(row.id)||!(row.revision===null&&row.created===null&&row.hash===null||validRevision(row.revision)&&validRevision(row.created)&&validHash(row.hash)))return reply({error:"invalid_source_row"},400);
    ids.add(row.id);
   }
  }
  if(kind==="reverse"&&items.length)return reply({error:"invalid_reverse"},400);
  const id=await hex(JSON.stringify([kind,p,cursor,nextCursor,done,items]));
  const prior=await first(db,"SELECT id FROM reconciliation_pages WHERE id=?",id);
  if(prior)return reply({ok:true,replayed:true});
  const now=new Date().toISOString();
  const statements=[];
  let next=nextCursor,finished=done,count=items.length;
  if(kind==="reverse"){
   // Read only a single bounded range of frozen source keys; absent source
   // rows are evidence, not instructions to delete anything.
   const r=await prep(db,"SELECT id FROM document_shadow WHERE collection_path=? AND id>? ORDER BY id LIMIT 30",p,cursor).all();
   count=r.results.length;next=count?r.results[count-1].id:cursor;finished=count<30;
  }
  statements.push(prep(db,"INSERT INTO reconciliation_pages VALUES(?,?,?,?,?,?,?,?,?)",id,b.runId,kind,p,cursor,next,finished?1:0,now,count));
  if(kind==="parent"){
   const children=items.map(c=>p?p+"/"+c:c);
   statements.push(prep(db,"INSERT OR IGNORE INTO reconciliation_tasks(kind,path) SELECT 'collection',value FROM json_each(?)",JSON.stringify(children)));
  }else if(kind==="collection"){
   const rows=JSON.stringify(items);
   statements.push(prep(db,STAGE_SQL,p,p,p,p,now,rows,p,p,p));
   statements.push(prep(db,"INSERT OR IGNORE INTO reconciliation_tasks(kind,path) SELECT 'parent',?||'/'||json_extract(value,'$.id') FROM json_each(?)",p,rows));
   if(finished)statements.push(prep(db,"INSERT OR IGNORE INTO reconciliation_tasks(kind,path) VALUES('reverse',?)",p));
  }else if(count){
   statements.push(prep(db,ABSENT_SQL,now,p,cursor,next));
  }
  statements.push(prep(db,"UPDATE reconciliation_tasks SET cursor=?,done=? WHERE kind=? AND path=?",next,finished?1:0,kind,p));
  const results=await db.batch(statements);
  return reply({ok:true,count,done:finished,rowsRead:results.reduce((n,r)=>n+(r.meta?.rows_read??0),0),rowsWritten:results.reduce((n,r)=>n+(r.meta?.rows_written??0),0)});
 }catch(e){
  const msg=String(e?.message??"");
  if(/quota|daily limit|rows (read|written) limit/i.test(msg))return reply({error:"reconciliation_d1_quota"},429);
  if(/reconciliation_cursor_conflict|reconciliation_source_changed|UNIQUE constraint/.test(msg))return reply({error:"reconciliation_cursor_conflict"},409);
  return reply({error:"reconciliation_storage_error"},503);
 }
}
