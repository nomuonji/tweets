import { headers } from "next/headers";
import { D1_SOURCE_FENCE_VERSION } from "./d1-source-fence";
import { d1Request,D1PublisherError } from "./d1-runtime-client";
function predicates(token:string){
  try{
    const [h,c]=token.split(".").slice(0,2).map(x=>JSON.parse(Buffer.from(x,"base64url").toString("utf8")));
    const now=Math.floor(Date.now()/1000);
    return {issuer:["https://oidc.vercel.com","https://oidc.vercel.com/nomuonjis-projects"].includes(c.iss),audience:c.aud==="https://vercel.com/nomuonjis-projects",subject:c.sub==="owner:nomuonjis-projects:project:tweets:environment:production",ownerId:c.owner_id==="team_stKqautWe3ekl6ZjYdGbiSgm",projectId:c.project_id==="prj_wqVMuyjlVNCjrG7TfRE3ibh3qgJ9",owner:c.owner==="nomuonjis-projects",project:c.project==="tweets",environment:c.environment==="production",iat:Number.isInteger(c.iat)&&c.iat<=now+30,nbf:Number.isInteger(c.nbf)&&c.nbf<=now+30,exp:Number.isInteger(c.exp)&&c.exp>now,lifetime:c.exp>c.iat&&c.exp-c.iat<=3660,ttlSeconds:Number.isInteger(c.exp)&&Number.isInteger(c.iat)?c.exp-c.iat:null,ageSeconds:Number.isInteger(c.iat)?now-c.iat:null,algorithm:h.alg==="RS256"};
  }catch{return {parse:false};}
}
export async function sourcePublisherReadiness(){
  let token:string|null=null;
  try{
    token=headers().get("x-vercel-oidc-token");
    if(!token)return {reachable:false,reason:"oidc_missing"};
    const r=await d1Request<{control:{mode:string;epoch:number;source_fence_verified:number};accounts:unknown;drafts:unknown;source:unknown}>("readiness",undefined,token);
    return {reachable:true,guardVersion:D1_SOURCE_FENCE_VERSION,control:r.control,accounts:r.accounts,drafts:r.drafts,source:r.source};
  }catch(e){return {reachable:false,reason:"worker_auth_or_connection",status:e instanceof D1PublisherError?e.status:null,predicates:token?predicates(token):null};}
}
