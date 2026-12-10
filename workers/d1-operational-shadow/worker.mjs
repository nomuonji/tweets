// Read-only runtime access to the operational shadow. No publish or generic SQL endpoint.
const VERSION = "operational-shadow-v1";
function reply(data, status = 200) {
  return Response.json(data, {status, headers:{"Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff"}});
}
async function authorized(req, env) {
  const expected = env.SHADOW_ACCESS_TOKEN;
  const supplied = req.headers.get("Authorization") ?? "";
  if (typeof expected !== "string" || expected.length !== 64 || !/^Bearer [0-9a-f]{64}$/.test(supplied)) return false;
  const enc = new TextEncoder();
  const [a,b] = await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(expected)),crypto.subtle.digest("SHA-256",enc.encode(supplied.slice(7)))]);
  let diff=0;const x=new Uint8Array(a),y=new Uint8Array(b);
  for(let i=0;i<x.length;i++) diff|=x[i]^y[i];
  return diff===0;
}
export default {
  async fetch(req, env) {
    if (!await authorized(req,env)) return reply({error:"unauthorized"},401);
    const url=new URL(req.url);
    if(req.method!=="GET")return reply({error:"method_not_allowed"},405);
    try {
      if(url.pathname==="/v1/shadow/status"){
        const result=await env.DB.batch([
          env.DB.prepare("SELECT count(*) AS count FROM drafts_shadow"),
          env.DB.prepare("SELECT a.id AS account_id, count(d.id) AS usable, json_extract(a.payload_json,'$.character_version') AS character_version, a.captured_at FROM schedule_accounts_shadow a LEFT JOIN drafts_shadow d ON d.account_id=a.id AND d.status IN ('scheduled','draft') AND coalesce(d.character_version,1)=json_extract(a.payload_json,'$.character_version') GROUP BY a.id ORDER BY a.id"),
          env.DB.prepare("SELECT count(*) AS count FROM publish_receipts_shadow"),
          env.DB.prepare("SELECT count(*) AS count FROM drafts_shadow d JOIN publish_receipts_shadow p ON p.source_draft_id=d.id"),
        ]);
        return reply({version:VERSION,authority:"firestore",publishEnabled:false,draftCount:result[0].results[0].count,accounts:result[1].results,receiptCount:result[2].results[0].count,overlap:result[3].results[0].count});
      }
      if(url.pathname==="/v1/shadow/drafts"){
        const account=url.searchParams.get("accountId")??"";
        const limit=Number(url.searchParams.get("limit")??50);
        if(!/^[a-zA-Z0-9_.-]{1,256}$/.test(account)||!Number.isInteger(limit)||limit<1||limit>100)return reply({error:"invalid_parameters"},400);
        const result=await env.DB.prepare("SELECT id,payload_json,source_update_time,source_create_time FROM drafts_shadow WHERE account_id=? ORDER BY created_at,id LIMIT ?").bind(account,limit).all();
        return reply({version:VERSION,authority:"firestore",items:result.results.map(row=>({id:row.id,data:JSON.parse(row.payload_json),sourceUpdateTime:row.source_update_time,sourceCreateTime:row.source_create_time}))});
      }
      return reply({error:"not_found"},404);
    }catch{return reply({error:"shadow_store_unavailable"},503);}
  }
};
