import { headers } from "next/headers";
import { d1Request } from "./d1-runtime-client";
export async function sourcePublisherReadiness(){
  try{
    const token=headers().get("x-vercel-oidc-token");
    if(!token)return {reachable:false,reason:"oidc_missing"};
    const r=await d1Request<{control:{mode:string;epoch:number;source_fence_verified:number};accounts:unknown;drafts:unknown;source:unknown}>("readiness",undefined,token);
    return {reachable:true,control:r.control,accounts:r.accounts,drafts:r.drafts,source:r.source};
  }catch{return {reachable:false,reason:"worker_auth_or_connection"};}
}
