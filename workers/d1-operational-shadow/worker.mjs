import {dataEndpoint} from "./data-store.mjs";
import { documentMigrationEndpoint } from "./document-migration.mjs";
import { publisherEndpoint } from "./publisher.mjs";
// Read-only runtime access to the operational shadow. No publish or generic SQL endpoint.
const VERSION = "operational-shadow-oidc-v1";
function reply(data, status = 200) {
  return Response.json(data, {status, headers:{"Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff"}});
}
// GitHub workload identity. No long-lived Cloudflare or application token is distributed.
const GITHUB_ISSUER="https://token.actions.githubusercontent.com";
const AUDIENCE="https://tweets-operational-shadow.youfree731.workers.dev";
const JWKS="https://token.actions.githubusercontent.com/.well-known/jwks";
const WORKFLOW="nomuonji/tweets/.github/workflows/d1-operational-validation.yml@refs/heads/main";
const REFRESH_WORKFLOW="nomuonji/tweets/.github/workflows/refresh-tokens.yml@refs/heads/main";
const MIGRATION_WORKFLOW="nomuonji/tweets/.github/workflows/d1-data-migration.yml@refs/heads/main";
const DATA_WORKFLOWS=["sync.yml","auto-sync.yml","pattern-analysis.yml","buzz-harness-relay.yml","external-discovery.yml","legacy-cohort-analysis.yml","performance-snapshots.yml"].map(name=>"nomuonji/tweets/.github/workflows/"+name+"@refs/heads/main");
const SCHEDULER_WORKFLOW="nomuonji/tweets/.github/workflows/scheduler.yml@refs/heads/main";
function decodeBase64Url(s){
  if(typeof s!=="string"||!s.length||!/^[A-Za-z0-9_-]+$/.test(s))throw new Error("invalid token encoding");
  return Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(s.length/4)*4,"=")),c=>c.charCodeAt(0));
}
function decodeJson(s){return JSON.parse(new TextDecoder().decode(decodeBase64Url(s)));}
export function validClaims(c,now,role='validation'){
  const scheduler=role==='scheduler',refresh=role==='refresh',migration=role==='migration',data=role==='data';
  return c.iss===GITHUB_ISSUER && c.aud===AUDIENCE &&
    ["repo:nomuonji/tweets:ref:refs/heads/main","repo:nomuonji@63096515/tweets@1080860740:ref:refs/heads/main"].includes(c.sub) &&
    c.repository==="nomuonji/tweets" && c.repository_id==="1080860740" &&
    c.repository_owner_id==="63096515" && c.ref==="refs/heads/main" &&
    (data?DATA_WORKFLOWS.includes(c.workflow_ref):c.workflow_ref===(scheduler?SCHEDULER_WORKFLOW:refresh?REFRESH_WORKFLOW:migration?MIGRATION_WORKFLOW:WORKFLOW)) && (data?["push","workflow_dispatch","schedule"]:scheduler?["push","workflow_dispatch","schedule","workflow_run"]:refresh||migration?["push","workflow_dispatch","schedule"]:["push","workflow_dispatch"]).includes(c.event_name) &&
    c.runner_environment==="github-hosted" &&
    Number.isInteger(c.exp)&&Number.isInteger(c.iat)&&Number.isInteger(c.nbf)&&
    c.exp>now && c.iat<=now+30 && c.nbf<=now+30 && c.exp>c.iat && c.exp-c.iat<=600;
}
export async function verifyGitHubToken(token,loadKeys=async()=>{
  const r=await fetch(JWKS,{redirect:"manual",headers:{Accept:"application/json"}});
  if(r.status!==200)throw new Error("JWKS unavailable");return (await r.json()).keys;
},now=Math.floor(Date.now()/1000),role="validation"){
  try{
    if(typeof token!=="string"||token.length>12000)return false;
    const parts=token.split(".");if(parts.length!==3)return false;
    const h=decodeJson(parts[0]);const c=decodeJson(parts[1]);
    if(h.alg!=="RS256"||typeof h.kid!=="string"||!h.kid||h.jku!==undefined||h.x5u!==undefined||h.crit!==undefined||!validClaims(c,now,role))return false;
    const keys=await loadKeys();const matches=keys.filter(k=>k.kid===h.kid&&k.kty==="RSA"&&(!k.alg||k.alg==="RS256")&&(!k.use||k.use==="sig"));
    if(matches.length!==1)return false;
    const key=await crypto.subtle.importKey("jwk",matches[0],{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,decodeBase64Url(parts[2]),new TextEncoder().encode(parts[0]+"."+parts[1]));
  }catch{return false;}
}
const VERCEL_OWNER="nomuonjis-projects";
const VERCEL_OWNER_ID="team_stKqautWe3ekl6ZjYdGbiSgm";
const VERCEL_PROJECT_ID="prj_wqVMuyjlVNCjrG7TfRE3ibh3qgJ9";
export function validVercelClaims(c,now){
  return ["https://oidc.vercel.com","https://oidc.vercel.com/"+VERCEL_OWNER].includes(c.iss) &&
    c.aud==="https://vercel.com/"+VERCEL_OWNER &&
    c.sub==="owner:"+VERCEL_OWNER+":project:tweets:environment:production" &&
    c.owner_id===VERCEL_OWNER_ID && c.project_id===VERCEL_PROJECT_ID && c.owner===VERCEL_OWNER &&
    c.project==="tweets" && c.environment==="production" &&
    Number.isInteger(c.exp)&&Number.isInteger(c.iat)&&Number.isInteger(c.nbf)&&
    c.exp>now && c.iat<=now+30 && c.nbf<=now+30 && c.exp>c.iat && now-c.iat<=3600;
}
export async function verifyVercelToken(token,loadKeys=async(issuer)=>{
  const r=await fetch(issuer+"/.well-known/jwks",{redirect:"manual",headers:{Accept:"application/json"}});
  if(r.status!==200)throw Error("Vercel JWKS unavailable");return (await r.json()).keys;
},now=Math.floor(Date.now()/1000)){
  try{
    if(typeof token!=="string"||token.length>12000)return false;
    const parts=token.split(".");if(parts.length!==3)return false;
    const h=decodeJson(parts[0]),c=decodeJson(parts[1]);
    if(h.alg!=="RS256"||typeof h.kid!=="string"||!h.kid||h.jku!==undefined||h.x5u!==undefined||h.crit!==undefined||!validVercelClaims(c,now))return false;
    const keys=await loadKeys(c.iss);const matches=keys.filter(k=>k.kid===h.kid&&k.kty==="RSA"&&(!k.alg||k.alg==="RS256")&&(!k.use||k.use==="sig"));
    if(matches.length!==1)return false;
    const key=await crypto.subtle.importKey("jwk",matches[0],{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,decodeBase64Url(parts[2]),new TextEncoder().encode(parts[0]+"."+parts[1]));
  }catch{return false;}
}
// Called only after the existing data-role JWT signature and claims checks.
export function verifiedDataBudgetRole(c){
  return c.workflow_ref==="nomuonji/tweets/.github/workflows/buzz-harness-relay.yml@refs/heads/main"?"relay":"data";
}
async function authorized(req){
  const value=req.headers.get("Authorization")??"";
  if(!value.startsWith("Bearer "))return null;
  const token=value.slice(7);
  if(await verifyGitHubToken(token))return "validation";
  if(await verifyGitHubToken(token,undefined,undefined,"scheduler"))return "scheduler";
  if(await verifyGitHubToken(token,undefined,undefined,"refresh"))return "refresh";
  if(await verifyGitHubToken(token,undefined,undefined,"migration"))return "migration";
  if(await verifyGitHubToken(token,undefined,undefined,"data"))return verifiedDataBudgetRole(decodeJson(token.split(".")[1]));
  if(await verifyVercelToken(token))return "source";
  return null;
}
export default {
  async fetch(req, env) {
    const role=await authorized(req);
    if (!role) return reply({error:"unauthorized"},401);
    const url=new URL(req.url);
    if(url.pathname.startsWith("/v1/publisher/data/"))return dataEndpoint(req,env.DB,role);
    if(url.pathname.startsWith("/v1/publisher/migration/"))return documentMigrationEndpoint(req,env.DB,role);
    if(url.pathname.startsWith("/v1/publisher/"))return publisherEndpoint(req,env.DB,role);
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
      return reply({error:"not_found"},404);
    }catch{return reply({error:"shadow_store_unavailable"},503);}
  }
};
