import { d1Request,type PublisherControl } from "./d1-runtime-client";
import { openCredential,sealCredential } from "./d1-credential-box";
import type { AccountDoc } from "@/lib/types";
type Row={id:string;account:AccountDoc;credential_box:string;dirty:number};
const WINDOW=48*3600000;
export async function refreshD1PublisherCredentials(){
  const {control,items}=await d1Request<{control:PublisherControl;items:Row[]}>("accounts");
  if(control.mode!=="active")return {refreshed:0,failed:[],skipped:items.length};
  let refreshed=0,skipped=0;const failed:string[]=[];
  for(const row of items){
    if(row.dirty||row.account.platform!=="threads"){skipped++;continue;}
    try{
      const old=openCredential(row.id,row.credential_box);
      const expiry=Date.parse(old.expires_at??"");
      if(Number.isFinite(expiry)&&expiry-Date.now()>WINDOW){skipped++;continue;}
      const access=old.refresh_token??old.access_token;
      if(!access||!old.user_id)throw Error("credential_missing");
      const endpoint=new URL("https://graph.threads.net/v1.0/refresh_access_token");
      endpoint.searchParams.set("grant_type","th_refresh_token");
      endpoint.searchParams.set("access_token",access);
      const response=await fetch(endpoint,{redirect:"error",signal:AbortSignal.timeout(20000)});
      if(!response.ok)throw Error("platform_refresh_failed");
      const data=await response.json() as {access_token?:string;expires_in?:number;token_type?:string};
      if(typeof data.access_token!=="string"||!data.access_token||typeof data.expires_in!=="number"||!Number.isFinite(data.expires_in)||data.expires_in<3600)throw Error("invalid_refresh_result");
      const now=Date.now(),expires=now+data.expires_in*1000;
      const box=sealCredential(row.id,{...old,access_token:data.access_token,refresh_token:data.access_token,refreshed_at:new Date(now).toISOString(),expires_at:new Date(expires).toISOString(),token_type:data.token_type??"Bearer"});
      const request={accountId:row.id,oldBox:row.credential_box,newBox:box,refreshedMs:now,expiresMs:expires};
      let saved=false;
      for(let i=0;i<3&&!saved;i++){try{saved=(await d1Request<{ok:boolean}>("credential/refresh",request)).ok;}catch{if(i===2)throw Error("credential_save_failed");}}
      if(!saved)throw Error("credential_save_failed");
      refreshed++;
    }catch{failed.push(row.id);}
  }
  return {refreshed,failed,skipped};
}
