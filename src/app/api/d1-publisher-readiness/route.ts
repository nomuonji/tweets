import { NextResponse } from "next/server";
import { headers } from "next/headers";
export const dynamic="force-dynamic";
export async function GET(){
  // No credential, JWT, private payload, or account IDs are returned.
  const token=headers().get("x-vercel-oidc-token");
  if(!token)return NextResponse.json({ok:false,reason:"oidc_missing"},{status:503,headers:{"Cache-Control":"no-store"}});
  try{
    const r=await fetch("https://tweets-operational-shadow.youfree731.workers.dev/v1/publisher/readiness",{headers:{Authorization:"Bearer "+token},cache:"no-store",redirect:"error"});
    return NextResponse.json({ok:r.ok,workerStatus:r.status},{status:r.ok?200:503,headers:{"Cache-Control":"no-store"}});
  }catch{return NextResponse.json({ok:false,reason:"worker_unreachable"},{status:503,headers:{"Cache-Control":"no-store"}});}
}
