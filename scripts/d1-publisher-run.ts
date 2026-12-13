// The production publisher has one permanent authority: D1.
import { d1Request,type PublisherState } from "@/lib/services/d1-runtime-client";
import { refreshD1PublisherCredentials } from "@/lib/services/d1-token-refresh";
import { executeD1Schedules } from "@/lib/services/d1-publisher-service";

async function main(){
  if(process.argv.includes("--shadow")||process.argv.includes("--activate"))throw Error("Publisher handover retired; historical reconciliation is read-only against Firebase.");
  const state=await d1Request<PublisherState>("state");
  if(state.control.mode!=="active"||state.control.source_fence_verified!==1)throw Error("D1 publisher authority is not active");
  const result=await executeD1Schedules();
  console.log(JSON.stringify({mode:"d1",...result}));
  try{
    const refresh=await refreshD1PublisherCredentials();
    console.log(JSON.stringify({operation:"d1_credential_refresh",...refresh}));
    if(refresh.failed.length)process.exitCode=1;
  }catch{console.warn("D1 credential refresh unavailable");process.exitCode=1;}
  if(result.failedAccountIds.length||result.noDraftAccountIds.length)process.exitCode=1;
}
main().catch(e=>{console.error("D1 publisher failed:",e instanceof Error&&e.message.startsWith("D1 publisher")?e.message:"runtime_or_precondition_failure");process.exitCode=1;});
