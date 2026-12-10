import { adminDb } from "@/lib/firebase/admin";
import type { Timestamp } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";

type Row = (string | null)[];
type Query = { sql: string; params?: Row };
type D1Result = { success: boolean; results?: Record<string, unknown>[]; meta?: { rows_written?: number } };
const apply = process.argv.includes("--apply");
const runId = randomUUID();
const started = new Date().toISOString();
const budget = 500;
const cfg = {
  account: process.env.CLOUDFLARE_ACCOUNT_ID,
  token: process.env.CLOUDFLARE_API_TOKEN,
  db: process.env.TWEETS_OPERATIONAL_D1_ID,
};
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new Error("Non-JSON Firestore value; use lossless encoding before migration.");
    }
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(obj).sort().map(key => [key, canonical(obj[key])]));
  }
  if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) throw new Error("Unsupported source value.");
  return value;
}
function json(value: unknown) { return JSON.stringify(canonical(value)); }
function iso(t?: Timestamp): string {
  if (!t) throw new Error("Missing source document timestamp");
  return new Date(t.seconds * 1000).toISOString().slice(0,19) + "." +
    String(Math.floor(t.nanoseconds / 1000)).padStart(6,"0") + "Z";
}
async function d1(batch: Query[]): Promise<D1Result[]> {
  const response = await fetch("https://api.cloudflare.com/client/v4/accounts/" + cfg.account + "/d1/database/" + cfg.db + "/query", {
    method: "POST", headers: {Authorization: "Bearer " + cfg.token, "Content-Type":"application/json"},
    body: JSON.stringify({batch}), signal: AbortSignal.timeout(30000),
  });
  // Do not emit raw response bodies, which can contain draft text or parameters.
  if (!response.ok) throw new Error("D1 request failed: HTTP " + response.status);
  const data = await response.json() as {success: boolean; result: D1Result[]};
  if (!data.success || data.result.some(r => !r.success)) throw new Error("D1 statement failed");
  return data.result;
}
const plans = [
  {table:"drafts_shadow", cols:["id","payload_json","source_update_time","source_create_time"], update:"source_update_time"},
  {table:"schedule_accounts_shadow", cols:["id","payload_json","captured_at"], update:"captured_at"},
  {table:"publish_receipts_shadow", cols:["id","account_id","source_draft_id","platform_post_id","created_at","text","source_update_time"], update:"source_update_time"},
] as const;
async function copy(plan: typeof plans[number], rows: Row[]) {
  const {table,cols,update}=plan;
  if (new Set(rows.map(r => r[0])).size !== rows.length) throw new Error("Duplicate source IDs");
  if (!apply) return {table, source:rows.length, verified:0, shadowOnly:null};
  const set=cols.slice(1).map(c=>c+"=excluded."+c).join(",");
  const sql="INSERT INTO "+table+"("+cols.join(",")+") VALUES("+cols.map(()=>"?").join(",")+") ON CONFLICT(id) DO UPDATE SET "+set+" WHERE excluded."+update+">"+table+"."+update;
  let verified=0;
  for(let i=0;i<rows.length;i+=10) {
    const chunk=rows.slice(i,i+10);
    await d1(chunk.map(params=>({sql,params})));
    const [read]=await d1([{sql:"SELECT "+cols.join(",")+" FROM "+table+" WHERE id IN ("+chunk.map(()=>"?").join(",")+")",params:chunk.map(r=>r[0])}]);
    for(const expected of chunk) {
      const actual=read.results?.find(r=>r.id===expected[0]);
      if(!actual || cols.some((c,j)=>actual[c]!==expected[j])) throw new Error("Readback mismatch in "+table+"; no cutover.");
      verified++;
    }
  }
  // Report orphaned shadow rows. For receipt history, previous 24h windows
  // intentionally accumulate; do not report old receipts as deleted.
  const [count]=await d1([{sql:"SELECT count(*) AS n FROM "+table}]);
  return {table,source:rows.length,verified,shadowOnly:Number(count.results?.[0]?.n??0)-rows.length};
}
async function main(){
  if(apply && (!cfg.account || !cfg.token || !cfg.db)) throw new Error("D1 runtime credentials missing");
  const cutoff=new Date(Date.now()-86400000).toISOString();
  const [drafts,accounts,posts]=await Promise.all([
    adminDb.collection("drafts").limit(budget+1).get(),
    adminDb.collection("accounts").limit(51).get(),
    adminDb.collection("posts").where("created_at",">",cutoff).orderBy("created_at","asc").limit(101).get(),
  ]);
  if(drafts.size>budget || accounts.size>50 || posts.size>100) throw new Error("Bounded snapshot exceeded; stop without writing.");
  const draftRows:Row[]=drafts.docs.map(d=>[d.id,json(d.data()),iso(d.updateTime),iso(d.createTime)]);
  const accountRows:Row[]=accounts.docs.map(d=>{const a=d.data();return [d.id,json({id:d.id,platform:a.platform,handle:a.handle,character_version:a.character_version??1,autoPostEnabled:a.autoPostEnabled===true,postSchedule:a.postSchedule??[],lastPostExecutedAt:a.lastPostExecutedAt??null}),started];});
  const postRows:Row[]=posts.docs.map(d=>{const p=d.data();if(!p.account_id||!p.created_at||typeof p.text!=="string")throw new Error("Invalid receipt");return[d.id,p.account_id,p.source_draft_id??null,p.platform_post_id??null,p.created_at,p.text,iso(d.updateTime)];});
  const stats=[];
  const groups=[draftRows,accountRows,postRows];
  for(let i=0;i<groups.length;i++) stats.push(await copy(plans[i],groups[i]));
  if(apply) {
    for(const s of stats) await d1([{sql:"INSERT INTO migration_runs(id,collection_name,started_at,finished_at,source_count,verified_count,status) VALUES(?,?,?,?,?,?,?)",params:[runId+":"+s.table,s.table,started,new Date().toISOString(),String(s.source),String(s.verified),"shadow_verified"]}]);
  }
  console.log(JSON.stringify({mode:apply?"shadow":"dry_run",stats,cutoff,authoritative:"firestore",cutover:false}));
}
main().catch(e=>{console.error("Shadow snapshot failed:",e instanceof Error?e.message:"unknown");process.exitCode=1;});
