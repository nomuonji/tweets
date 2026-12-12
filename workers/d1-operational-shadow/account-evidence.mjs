// Private, append-only research surface. Does not depend on publisher mode or Firestore.
const platforms=new Set(["threads","instagram","x","tiktok","youtube","facebook","other"]);
const idPattern=/^(obs|ana)_[a-f0-9]{64}$/;
const reply=(v,status=200)=>Response.json(v,{status,headers:{"Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff"}});
const str=(v,n)=>typeof v==="string"&&v.trim().length>0&&v.length<=n;
const handleOk=v=>typeof v==="string"&&/^[a-z0-9_.-]{1,200}$/.test(v);
const dateOk=v=>typeof v==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
const exact=(v,keys)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
async function idFor(kind,record){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(canonical(record))));return (kind==="observation"?"obs_":"ana_")+Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");}
function validateCommon(r){return platforms.has(r.platform)&&handleOk(r.handle)&&dateOk(r.observed_at)&&str(r.source,100)&&str(r.source_ref,1000)&&str(r.limitations,2000);}
export function validateRecord(kind,r){
 if(!r||!validateCommon(r))return false;
 const common=["platform","handle","observed_at","source","source_ref","limitations"];
 if(kind==="observation"){
  if(!exact(r,[...common,"window_label","period_start","period_end","metrics","facts"])||!str(r.window_label,200)||!Array.isArray(r.metrics)||r.metrics.length>50||!Array.isArray(r.facts)||r.facts.length>30||(!r.metrics.length&&!r.facts.length))return false;
  if((r.period_start===null)!==(r.period_end===null)||r.period_start!==null&&(!dateOk(r.period_start)||!dateOk(r.period_end)||Date.parse(r.period_start)>Date.parse(r.period_end)||Date.parse(r.period_end)>Date.parse(r.observed_at)))return false;
  if(!r.metrics.every(m=>exact(m,["name","value","unit","scope"])&&str(m.name,100)&&Number.isFinite(m.value)&&str(m.unit,40)&&str(m.scope,200)))return false;
  const keys=r.metrics.map(m=>JSON.stringify([m.name,m.unit,m.scope]));return new Set(keys).size===keys.length&&r.facts.every(f=>str(f,2000));
 }
 if(kind==="analysis")return exact(r,[...common,"observation_ids","findings","hypotheses","recommendations","counterevidence","next_test"])&&Array.isArray(r.observation_ids)&&r.observation_ids.length>=1&&r.observation_ids.length<=30&&new Set(r.observation_ids).size===r.observation_ids.length&&r.observation_ids.every(x=>typeof x==="string"&&idPattern.test(x)&&x.startsWith("obs_"))&&["findings","hypotheses","recommendations","counterevidence","next_test"].every(k=>Array.isArray(r[k])&&r[k].length<=20&&r[k].every(x=>str(x,2000)))&&r.findings.length>0;
 return false;
}
const all=async(db,sql,...p)=>(await db.prepare(sql).bind(...p).all()).results;
const first=async(db,sql,...p)=>db.prepare(sql).bind(...p).first();
function unpack(row){return {id:row.id,kind:row.kind,account_id:row.account_id,created_at:row.created_at,quality:row.kind==="observation"?"reported":"inferred",...JSON.parse(row.payload_json),deployment_authorized:false};}
async function accountMatch(db,platform,handle){const rows=await all(db,"SELECT id FROM publisher_accounts WHERE json_extract(account_json,'$.platform')=? AND lower(json_extract(account_json,'$.handle'))=? LIMIT 2",platform,handle);return rows.length===1?rows[0].id:null;}
async function save(db,kind,record){
 if(!validateRecord(kind,record))return reply({error:"invalid_evidence"},400);
 if(kind==="analysis"){
  const refs=await all(db,"SELECT id,platform,handle FROM account_evidence WHERE kind='observation' AND id IN ("+record.observation_ids.map(()=>"?").join(",")+")",...record.observation_ids);
  if(refs.length!==record.observation_ids.length||!refs.some(r=>r.platform===record.platform&&r.handle===record.handle))return reply({error:"missing_or_unrelated_observation"},400);
 }
 const id=await idFor(kind,record),old=await first(db,"SELECT * FROM account_evidence WHERE id=?",id);
 if(old)return reply({item:unpack(old),replayed:true});
 const account=await accountMatch(db,record.platform,record.handle);
 await db.prepare("INSERT OR IGNORE INTO account_evidence(id,kind,platform,handle,account_id,observed_at,created_at,payload_json) VALUES(?,?,?,?,?,?,?,?)").bind(id,kind,record.platform,record.handle,account,record.observed_at,new Date().toISOString(),JSON.stringify(record)).run();
 const row=await first(db,"SELECT * FROM account_evidence WHERE id=?",id);
 return reply({item:unpack(row)});
}
async function list(db,kind,b){
 if(!exact(b,["platform","handle","limit","cursor"])||b.platform!==undefined&&!platforms.has(b.platform)||b.handle!==undefined&&!handleOk(b.handle)||!Number.isSafeInteger(b.limit)||b.limit<1||b.limit>50||b.cursor!==undefined&&!idPattern.test(b.cursor))return reply({error:"invalid_filter"},400);
 const filters=["kind=?"],params=[kind];
 if(b.platform!==undefined){filters.push("platform=?");params.push(b.platform);}
 if(b.handle!==undefined){filters.push("handle=?");params.push(b.handle);}
 if(b.cursor){const c=await first(db,"SELECT kind,platform,handle,observed_at FROM account_evidence WHERE id=?",b.cursor);if(!c||c.kind!==kind||b.platform!==undefined&&c.platform!==b.platform||b.handle!==undefined&&c.handle!==b.handle)return reply({error:"invalid_cursor"},400);filters.push("(observed_at<? OR (observed_at=? AND id<?))");params.push(c.observed_at,c.observed_at,b.cursor);}
 const rows=await all(db,"SELECT * FROM account_evidence WHERE "+filters.join(" AND ")+" ORDER BY observed_at DESC,id DESC LIMIT ?",...params,b.limit+1);
 return reply({items:rows.slice(0,b.limit).map(unpack),nextCursor:rows.length>b.limit?rows[b.limit-1].id:null});
}
export async function accountEvidenceEndpoint(req,db,role){
 if(role!=="source")return reply({error:"forbidden"},403);
 if(req.method!=="POST")return reply({error:"method_not_allowed"},405);
 try{
  const raw=await req.text();if(new TextEncoder().encode(raw).length>200000)return reply({error:"body_limit"},413);
  let b;try{b=JSON.parse(raw);}catch{return reply({error:"invalid_json"},400);}
  if(!b||typeof b!=="object"||Array.isArray(b))return reply({error:"invalid_body"},400);
  const path=new URL(req.url).pathname;
  if(path.endsWith("/save-observation"))return await save(db,"observation",b);
  if(path.endsWith("/save-analysis"))return await save(db,"analysis",b);
  if(path.endsWith("/list-observations"))return await list(db,"observation",b);
  if(path.endsWith("/list-analyses"))return await list(db,"analysis",b);
  if(path.endsWith("/strategy-evidence")){
   if(!exact(b,["accountId","limit"])||!str(b.accountId,256)||!Number.isSafeInteger(b.limit)||b.limit<1||b.limit>50)return reply({error:"invalid_filter"},400);
   const a=await first(db,"SELECT id,lower(json_extract(account_json,'$.handle')) AS handle,json_extract(account_json,'$.platform') AS platform,character_version FROM publisher_accounts WHERE id=?",b.accountId);
   if(!a||!handleOk(a.handle))return reply({error:"account_not_found"},404);
   const filter={platform:a.platform,handle:a.handle,limit:b.limit};
   const [o,n]=await Promise.all([list(db,"observation",filter),list(db,"analysis",filter)]);
   return reply({account:a,observations:await o.json(),analyses:await n.json(),notice:"External reports and hypotheses are research inputs, not verified causal results or approval.",deployment_authorized:false});
  }
  return reply({error:"not_found"},404);
 }catch{return reply({error:"account_evidence_unavailable"},503);}
}
