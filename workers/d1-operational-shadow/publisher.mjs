// Private workload-identity endpoints, not a generic SQL interface.
const MAX_BODY=900000;
const ID=/^[A-Za-z0-9_.:-]{1,256}$/;
const validId=x=>typeof x==="string"&&ID.test(x);
const str=(x,n=100000)=>typeof x==="string"&&x.length<=n;
const int=x=>Number.isSafeInteger(x);
const json=x=>JSON.stringify(x);
const response=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff"}});
async function body(req){
  const raw=await req.text();if(raw.length>MAX_BODY)throw Error("invalid_body");
  const b=JSON.parse(raw);if(!b||typeof b!=="object"||Array.isArray(b))throw Error("invalid_body");return b;
}
const all=async(db,sql,...p)=>(await db.prepare(sql).bind(...p).all()).results;
const first=async(db,sql,...p)=>db.prepare(sql).bind(...p).first();
const run=async(db,sql,...p)=>db.prepare(sql).bind(...p).run();
const prep=(db,sql,...p)=>db.prepare(sql).bind(...p);
const mode=async(db)=>first(db,"SELECT mode,epoch,source_fence_verified FROM publisher_control WHERE id=1");
function validateSnapshot(b){
  if(!validId(b.id)||!int(b.generation)||!str(b.capturedAt,40)||!Array.isArray(b.accounts)||!Array.isArray(b.drafts)||!Array.isArray(b.receipts)||
     b.accounts.length<1||b.accounts.length>50||b.drafts.length>500||b.receipts.length>200)throw Error("invalid_snapshot");
  for(const a of b.accounts)if(!validId(a.id)||!a.account||a.account.id!==a.id||!["threads","x"].includes(a.account.platform)||
    !int(a.version)||a.version<1||![0,1].includes(a.enabled)||!str(a.revision,50)||
    (a.lastSlot!==null&&!int(a.lastSlot))||(a.credentialBox!==null&&!str(a.credentialBox,40000))||
    (a.enabled===1&&(!a.credentialBox||a.account.platform!=="threads")))throw Error("invalid_account");
  const accounts=new Set(b.accounts.map(a=>a.id));if(accounts.size!==b.accounts.length)throw Error("duplicate_account");
  const drafts=new Set();for(const d of b.drafts){
    if(!validId(d.id)||drafts.has(d.id)||!accounts.has(d.accountId)||!d.payload||d.payload.id!==d.id||
      d.payload.target_account_id!==d.accountId||!str(d.fullText,20000)||!str(d.revision,50)||!int(d.version)||d.version<1||
      !str(d.createdAt,50)||!int(d.eligibleAfter)||!["ready","failed","cancelled","ambiguous"].includes(d.state))throw Error("invalid_draft");
    drafts.add(d.id);
  }
  const receipts=new Set();for(const p of b.receipts){
    if(!validId(p.id)||receipts.has(p.id)||!validId(p.accountId)||(p.draftId!==null&&!validId(p.draftId))||!str(p.text,20000)||!int(p.createdMs))throw Error("invalid_receipt");
    receipts.add(p.id);
  }
  return b;
}
async function snapshot(db,b){
  validateSnapshot(b);
  const existing=await first(db,"SELECT id FROM publisher_snapshots WHERE id=?",b.id);
  if(existing)return response({ok:true,replayed:true});
  const accounts=json(b.accounts),drafts=json(b.drafts),receipts=json(b.receipts);
  // The insert trigger verifies generation and absence of any unfinished source
  // mutation in the very same D1 transaction as replacement/upsert.
  await db.batch([
    prep(db,"INSERT INTO publisher_snapshots VALUES(?,?,?,?,?,?)",b.id,b.generation,b.capturedAt,b.accounts.length,b.drafts.length,b.receipts.length),
    prep(db,`INSERT INTO publisher_accounts(id,account_json,credential_box,source_revision,enabled,character_version,last_slot_ms,dirty)
    SELECT json_extract(value,'$.id'),json_extract(value,'$.account'),json_extract(value,'$.credentialBox'),json_extract(value,'$.revision'),json_extract(value,'$.enabled'),json_extract(value,'$.version'),json_extract(value,'$.lastSlot'),0 FROM json_each(?) WHERE 1
    ON CONFLICT(id) DO UPDATE SET account_json=CASE WHEN publisher_accounts.credential_box IS NOT NULL AND COALESCE(json_extract(publisher_accounts.account_json,'$.credentialUpdatedMs'),0)>COALESCE(json_extract(excluded.account_json,'$.credentialUpdatedMs'),0)
    THEN json_set(excluded.account_json,'$.credentialUpdatedMs',json_extract(publisher_accounts.account_json,'$.credentialUpdatedMs'),'$.credentialExpiresMs',json_extract(publisher_accounts.account_json,'$.credentialExpiresMs'))
    ELSE excluded.account_json END,
    credential_box=CASE WHEN publisher_accounts.credential_box IS NOT NULL AND COALESCE(json_extract(publisher_accounts.account_json,'$.credentialUpdatedMs'),0)>COALESCE(json_extract(excluded.account_json,'$.credentialUpdatedMs'),0)
    THEN publisher_accounts.credential_box ELSE COALESCE(excluded.credential_box,publisher_accounts.credential_box) END,source_revision=excluded.source_revision,
    enabled=excluded.enabled,character_version=excluded.character_version,last_slot_ms=CASE WHEN publisher_accounts.last_slot_ms IS NULL THEN excluded.last_slot_ms WHEN excluded.last_slot_ms IS NULL THEN publisher_accounts.last_slot_ms ELSE MAX(publisher_accounts.last_slot_ms,excluded.last_slot_ms) END,dirty=0
    WHERE excluded.source_revision>=publisher_accounts.source_revision`,accounts),
    prep(db,"UPDATE publisher_accounts SET enabled=0,dirty=1 WHERE id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?))",accounts),
    prep(db,`INSERT INTO publisher_receipts(id,account_id,draft_id,attempt_id,full_text,created_ms,post_json)
    SELECT json_extract(value,'$.id'),json_extract(value,'$.accountId'),json_extract(value,'$.draftId'),NULL,json_extract(value,'$.text'),json_extract(value,'$.createdMs'),NULL FROM json_each(?) WHERE 1
    ON CONFLICT(id) DO UPDATE SET draft_id=COALESCE(publisher_receipts.draft_id,excluded.draft_id)
    WHERE publisher_receipts.attempt_id IS NULL AND publisher_receipts.account_id=excluded.account_id AND publisher_receipts.full_text=excluded.full_text`,receipts),
    prep(db,`INSERT INTO publisher_drafts(id,account_id,payload_json,full_text,source_revision,character_version,created_at,eligible_after_ms,state)
    SELECT json_extract(value,'$.id'),json_extract(value,'$.accountId'),json_extract(value,'$.payload'),json_extract(value,'$.fullText'),json_extract(value,'$.revision'),json_extract(value,'$.version'),json_extract(value,'$.createdAt'),json_extract(value,'$.eligibleAfter'),
      CASE WHEN EXISTS(SELECT 1 FROM publisher_receipts r WHERE r.draft_id=json_extract(value,'$.id')) THEN 'published' ELSE json_extract(value,'$.state') END
    FROM json_each(?) WHERE 1
    ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,full_text=excluded.full_text,source_revision=excluded.source_revision,character_version=excluded.character_version,created_at=excluded.created_at,eligible_after_ms=excluded.eligible_after_ms,state=excluded.state
    WHERE publisher_drafts.state IN ('ready','cancelled','failed') AND NOT EXISTS(SELECT 1 FROM publisher_attempts t WHERE t.draft_id=publisher_drafts.id) AND excluded.source_revision>=publisher_drafts.source_revision`,drafts),
    prep(db,`UPDATE publisher_drafts SET state='cancelled' WHERE state='ready' AND id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?))`,drafts),
    prep(db,"UPDATE publisher_accounts SET dirty=1 WHERE id IN (SELECT d.account_id FROM publisher_drafts d WHERE d.state='ambiguous' AND NOT EXISTS(SELECT 1 FROM publisher_attempts t WHERE t.draft_id=d.id))"),
  ]);
  return response({ok:true,counts:{accounts:b.accounts.length,drafts:b.drafts.length,receipts:b.receipts.length}});
}
export async function publisherEndpoint(req,db,role){
  const url=new URL(req.url),p=url.pathname;
  try{
    if(p==="/v1/publisher/readiness"&&req.method==="GET"){
      const [control,accounts,drafts,attempts,last,clock]=await db.batch([
        db.prepare("SELECT mode,epoch,source_fence_verified FROM publisher_control"),
        db.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(enabled),0) AS enabled,COALESCE(SUM(enabled=1 AND credential_box IS NOT NULL),0) AS credential_ready,COALESCE(SUM(dirty),0) AS dirty FROM publisher_accounts"),
        db.prepare("SELECT state,COUNT(*) AS count FROM publisher_drafts GROUP BY state"),
        db.prepare("SELECT phase,COUNT(*) AS count FROM publisher_attempts GROUP BY phase"),
        db.prepare("SELECT captured_at,account_count,draft_count,receipt_count FROM publisher_snapshots ORDER BY captured_at DESC LIMIT 1"),
        db.prepare("SELECT generation,(SELECT count(*) FROM publisher_source_mutations WHERE closed_at_ms IS NULL) AS open_mutations FROM publisher_source_clock"),
      ]);
      return response({control:control.results[0],accounts:accounts.results[0],drafts:drafts.results,attempts:attempts.results,lastSnapshot:last.results[0]??null,source:clock.results[0]});
    }
    if(p==="/v1/publisher/operational-inventory"&&req.method==="GET"&&["source","scheduler","validation"].includes(role)){
      const c=await mode(db);
      if(c.mode!=="active")return response({error:"publisher_not_active"},409);
      const rows=await all(db,`SELECT a.id,a.account_json,a.enabled,a.dirty,a.character_version,a.last_slot_ms,
        (SELECT COUNT(*) FROM publisher_drafts d WHERE d.account_id=a.id AND d.state='ready' AND d.character_version=a.character_version) AS usable,
        (SELECT COUNT(*) FROM publisher_drafts d WHERE d.account_id=a.id AND d.state IN ('claimed','publishing','ambiguous')) AS locked
        FROM publisher_accounts a ORDER BY a.id`);
      return response({authority:"d1",items:rows.map(a=>{
        const d=JSON.parse(a.account_json);
        return {accountId:a.id,platform:d.platform,handle:d.handle,autoPostEnabled:a.enabled===1,discoveryEnabled:d.discoveryEnabled??(a.enabled===1),postSchedule:d.postSchedule??[],lastPostExecutedAt:a.last_slot_ms===null?null:new Date(a.last_slot_ms).toISOString(),characterVersion:a.character_version,usableDrafts:a.usable,lockedDrafts:a.locked,dirty:a.dirty===1};
      })});
    }
    if(p==="/v1/publisher/operational-drafts"&&req.method==="GET"&&["source","scheduler"].includes(role)){
      const accountId=url.searchParams.get("accountId");
      if(!validId(accountId))return response({error:"invalid_account"},400);
      const c=await mode(db);if(c.mode!=="active")return response({error:"publisher_not_active"},409);
      const rows=await all(db,"SELECT id,payload_json,state FROM publisher_drafts WHERE account_id=? AND state NOT IN ('published','cancelled') ORDER BY json_extract(payload_json,'$.updated_at') DESC,id LIMIT 501",accountId);
      if(rows.length>500)return response({error:"inventory_bound_exceeded"},503);
      return response({authority:"d1",items:rows.map(r=>{const d=JSON.parse(r.payload_json);return {...d,id:r.id,status:r.state==="ready"?(d.status==="draft"?"draft":"scheduled"):r.state==="failed"?"failed":"publishing",d1State:r.state};})});
    }
    if(role==="refresh"&&p==="/v1/publisher/managed-accounts"&&req.method==="GET"){
      const c=await mode(db);
      const rows=await all(db,"SELECT id FROM publisher_accounts WHERE enabled=1 AND credential_box IS NOT NULL ORDER BY id");
      return response({control:c,ids:c.mode==="active"?rows.map(r=>r.id):[]});
    }
    if(role==="source"){
      if(p==="/v1/publisher/mutation/begin"&&req.method==="POST"){
        const b=await body(req);if(!validId(b.id)||(b.accountId!==null&&!validId(b.accountId))||(b.draftId!==null&&!validId(b.draftId)))return response({error:"invalid_mutation"},400);
        const existing=await first(db,"SELECT id,closed_at_ms FROM publisher_source_mutations WHERE id=?",b.id);
        if(existing)return response({ok:existing.closed_at_ms===null},existing.closed_at_ms===null?200:409);
        let account=b.accountId;
        if(b.draftId){const d=await first(db,"SELECT account_id FROM publisher_drafts WHERE id=?",b.draftId);if(d)account=d.account_id;}
        await run(db,"INSERT INTO publisher_source_mutations(id,account_id,draft_id,opened_at_ms) VALUES(?,?,?,?)",b.id,account,b.draftId,Date.now());
        return response({ok:true});
      }
      if(p==="/v1/publisher/mutation/finish"&&req.method==="POST"){
        const b=await body(req);if(!validId(b.id))return response({error:"invalid_mutation"},400);
        await run(db,"UPDATE publisher_source_mutations SET closed_at_ms=COALESCE(closed_at_ms,?) WHERE id=?",Date.now(),b.id);
        return response({ok:true});
      }
      return response({error:"forbidden"},403);
    }
    if(role!=="scheduler")return response({error:"forbidden"},403);
    if(p==="/v1/publisher/state"&&req.method==="GET"){
      const c=await mode(db);
      if(url.search==="?view=control")return response({control:c});
      const source=await first(db,"SELECT generation,(SELECT count(*) FROM publisher_source_mutations WHERE closed_at_ms IS NULL) AS open_mutations FROM publisher_source_clock");
      return response({control:c,source});
    }
    if(p==="/v1/publisher/snapshot"&&req.method==="POST")return await snapshot(db,await body(req));
    if(p==="/v1/publisher/activate"&&req.method==="POST"){
      const b=await body(req);
      if(!int(b.epoch)||!int(b.generation)||b.guardVersion!=="publisher-source-fence-v1")return response({error:"invalid_activation"},400);
      const r=await run(db,`UPDATE publisher_control SET mode='active',source_fence_verified=1,epoch=epoch+1,updated_at=?
        WHERE id=1 AND mode='shadow' AND epoch=? AND
        EXISTS(SELECT 1 FROM publisher_source_clock WHERE id=1 AND generation=?) AND
        NOT EXISTS(SELECT 1 FROM publisher_source_mutations WHERE closed_at_ms IS NULL) AND
        EXISTS(SELECT 1 FROM publisher_snapshots WHERE generation=? AND captured_at>=?) AND
        NOT EXISTS(SELECT 1 FROM publisher_drafts WHERE state='ambiguous') AND
        NOT EXISTS(SELECT 1 FROM publisher_attempts) AND
        EXISTS(SELECT 1 FROM publisher_handover_attestations WHERE guard_version='publisher-source-fence-v1' AND verified_at>=?)`,new Date().toISOString(),b.epoch,b.generation,b.generation,new Date(Date.now()-300000).toISOString(),new Date(Date.now()-1800000).toISOString());
      if(r.meta.changes!==1)return response({error:"activation_precondition_failed"},409);
      return response({ok:true,control:await mode(db)});
    }
    if(p==="/v1/publisher/accounts"&&req.method==="GET"){
      // Only the scheduled runtime role can receive encrypted credential boxes.
      const rows=await all(db,"SELECT id,account_json,credential_box,character_version,last_slot_ms,enabled,dirty FROM publisher_accounts WHERE enabled=1 ORDER BY id");
      return response({control:await mode(db),items:rows.map(a=>({...a,account:JSON.parse(a.account_json),account_json:undefined}))});
    }
    if(p==="/v1/publisher/credential/refresh"&&req.method==="POST"){
      const b=await body(req);if(!validId(b.accountId)||!str(b.oldBox,40000)||!str(b.newBox,40000)||!b.newBox||!int(b.refreshedMs)||!int(b.expiresMs)||b.refreshedMs>Date.now()+60000||b.expiresMs<=b.refreshedMs+3600000)return response({error:"invalid_credential_refresh"},400);
      const r=await run(db,"UPDATE publisher_accounts SET credential_box=?,account_json=json_set(account_json,'$.credentialUpdatedMs',?,'$.credentialExpiresMs',?) WHERE id=? AND enabled=1 AND dirty=0 AND credential_box=? AND COALESCE(json_extract(account_json,'$.credentialUpdatedMs'),0)<? AND EXISTS(SELECT 1 FROM publisher_control WHERE id=1 AND mode='active')",b.newBox,b.refreshedMs,b.expiresMs,b.accountId,b.oldBox,b.refreshedMs);
      if(r.meta.changes===1)return response({ok:true});
      const existing=await first(db,"SELECT credential_box FROM publisher_accounts WHERE id=?",b.accountId);
      return response({ok:existing?.credential_box===b.newBox},existing?.credential_box===b.newBox?200:409);
    }
    if(p==="/v1/publisher/skip"&&req.method==="POST"){
      const b=await body(req);if(!validId(b.accountId)||!int(b.slotMs)||!int(b.epoch)||b.slotMs>=Date.now()-21600000)return response({error:"invalid_skip"},400);
      const r=await run(db,"UPDATE publisher_accounts SET last_slot_ms=? WHERE id=? AND enabled=1 AND dirty=0 AND (last_slot_ms IS NULL OR last_slot_ms<?) AND EXISTS(SELECT 1 FROM publisher_control WHERE id=1 AND mode='active' AND epoch=?) AND NOT EXISTS(SELECT 1 FROM publisher_attempts t WHERE t.account_id=? AND t.phase IN ('claimed','publishing','ambiguous'))",b.slotMs,b.accountId,b.slotMs,b.epoch,b.accountId);
      return response({ok:r.meta.changes===1});
    }
    if(p==="/v1/publisher/claim"&&req.method==="POST"){
      const b=await body(req);if(!validId(b.id)||!validId(b.accountId)||!int(b.slotMs)||!int(b.epoch))return response({error:"invalid_claim"},400);
      const now=Date.now();
      const account=await first(db,"SELECT account_json FROM publisher_accounts WHERE id=?",b.accountId);
      const slot=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(b.slotMs));
      if(!account||b.slotMs%60000!==0||!(JSON.parse(account.account_json).postSchedule??[]).includes(slot))return response({error:"slot_not_configured"},409);
      const existing=await first(db,"SELECT t.*,d.payload_json FROM publisher_attempts t JOIN publisher_drafts d ON d.id=t.draft_id WHERE t.id=?",b.id);
      if(existing){if(existing.account_id!==b.accountId||existing.slot_ms!==b.slotMs||existing.epoch!==b.epoch)return response({error:"claim_id_conflict"},409);return response({claim:{...existing,draft:JSON.parse(existing.payload_json),payload_json:undefined}});}
      const result=await run(db,`INSERT INTO publisher_attempts(id,epoch,account_id,slot_ms,draft_id,phase,lease_until_ms,started_at_ms)
        SELECT ?,?,d.account_id,?,d.id,'claimed',?,? FROM publisher_drafts d JOIN publisher_accounts a ON a.id=d.account_id
        WHERE d.account_id=? AND d.state='ready' AND d.character_version=a.character_version AND d.eligible_after_ms<=?
        AND NOT EXISTS(SELECT 1 FROM publisher_attempts t WHERE t.draft_id=d.id OR (t.account_id=d.account_id AND t.phase IN ('claimed','publishing','ambiguous')))
        AND NOT EXISTS(SELECT 1 FROM publisher_receipts r WHERE r.draft_id=d.id OR (r.account_id=d.account_id AND r.full_text=d.full_text AND r.created_ms>?))
        ORDER BY d.created_at,d.id LIMIT 1`,b.id,b.epoch,b.slotMs,now+900000,now,b.accountId,now,now-86400000);
      if(result.meta.changes===0)return response({claim:null});
      const t=await first(db,"SELECT t.*,d.payload_json FROM publisher_attempts t JOIN publisher_drafts d ON d.id=t.draft_id WHERE t.id=?",b.id);
      return response({claim:{...t,draft:JSON.parse(t.payload_json),payload_json:undefined}});
    }
    if(p==="/v1/publisher/checkpoint"&&req.method==="POST"){
      const b=await body(req);if(!validId(b.id)||!["publishing","ambiguous","failed","cancelled"].includes(b.phase)||(b.creationId!==null&&!validId(b.creationId)))return response({error:"invalid_checkpoint"},400);
      const old=await first(db,"SELECT phase FROM publisher_attempts WHERE id=?",b.id);if(!old)return response({error:"not_found"},404);
      await run(db,"UPDATE publisher_attempts SET phase=?,creation_id=COALESCE(?,creation_id),last_error_kind=? WHERE id=?",b.phase,b.creationId,str(b.kind,80)?b.kind:null,b.id);
      return response({ok:true});
    }
    if(p==="/v1/publisher/unresolved"&&req.method==="GET"){
      const rows=await all(db,"SELECT t.*,d.payload_json FROM publisher_attempts t JOIN publisher_drafts d ON d.id=t.draft_id WHERE t.phase IN ('claimed','publishing','ambiguous') ORDER BY t.started_at_ms");
      return response({items:rows.map(t=>({...t,draft:JSON.parse(t.payload_json),payload_json:undefined}))});
    }
    if(p==="/v1/publisher/finalize"&&req.method==="POST"){
      const b=await body(req);if(!validId(b.attemptId)||!b.post||!validId(b.post.id)||!validId(b.post.account_id)||!validId(b.post.source_draft_id)||!str(b.post.text,20000)||!Number.isFinite(Date.parse(b.post.created_at)))return response({error:"invalid_receipt"},400);
      const existing=await first(db,"SELECT id,account_id,draft_id FROM publisher_receipts WHERE attempt_id=?",b.attemptId);
      if(existing)return response({ok:existing.id===b.post.id&&existing.account_id===b.post.account_id&&existing.draft_id===b.post.source_draft_id},existing.id===b.post.id&&existing.account_id===b.post.account_id&&existing.draft_id===b.post.source_draft_id?200:409);
      await run(db,"INSERT INTO publisher_receipts VALUES(?,?,?,?,?,?,?)",b.post.id,b.post.account_id,b.post.source_draft_id,b.attemptId,b.post.text,Date.parse(b.post.created_at),json(b.post));
      return response({ok:true});
    }
    if(p==="/v1/publisher/outbox"&&req.method==="GET"){
      return response({items:await all(db,"SELECT o.attempt_id,o.post_id,r.post_json,t.slot_ms,d.source_revision FROM publisher_outbox o JOIN publisher_receipts r ON r.id=o.post_id JOIN publisher_attempts t ON t.id=o.attempt_id JOIN publisher_drafts d ON d.id=t.draft_id WHERE o.mirrored_at IS NULL ORDER BY o.created_ms LIMIT 50")});
    }
    if(p==="/v1/publisher/mirrored"&&req.method==="POST"){
      const b=await body(req);if(!validId(b.attemptId))return response({error:"invalid_attempt"},400);
      await run(db,"UPDATE publisher_outbox SET mirrored_at=COALESCE(mirrored_at,?) WHERE attempt_id=?",new Date().toISOString(),b.attemptId);
      return response({ok:true});
    }
    return response({error:"not_found"},404);
  }catch(e){
    // SQL input, credentials, source payloads, and platform bodies never go to logs.
    const message=String(e?.message??"");
    const conflict=/publisher_|source_snapshot_raced_mutation|draft_owned_by_publisher|UNIQUE constraint/.test(message);
    return response({error:conflict?"publisher_conflict":"publisher_store_unavailable"},conflict?409:503);
  }
}
