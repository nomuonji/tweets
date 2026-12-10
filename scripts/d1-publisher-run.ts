// The legacy scheduler is intentionally not invoked from this entrypoint.
// Once active, Firestore is a best-effort staging and read-model dependency,
// never a fallback publishing authority.
import { d1Request,type PublisherState } from "@/lib/services/d1-runtime-client";
import { openCredential } from "@/lib/services/d1-credential-box";
import { executeD1Schedules } from "@/lib/services/d1-publisher-service";
type Readiness={lastSnapshot:{captured_at:string}|null;source:{generation:number;open_mutations:number};accounts:{enabled:number;credential_ready:number;dirty:number}};
async function main(){
  const shadow=process.argv.includes("--shadow");
  const state=await d1Request<PublisherState>("state");
  if(shadow){
    if(state.control.mode!=="shadow")throw Error("Shadow run refuses active authority");
    const {snapshotPublisher}=await import("@/lib/services/d1-publisher-source");
    await snapshotPublisher();
    const status=await d1Request<Readiness>("readiness");
    const accounts=await d1Request<{items:{id:string;credential_box:string}[]}>("accounts");
    for(const a of accounts.items){const t=openCredential(a.id,a.credential_box);if(!t.access_token||!t.user_id)throw Error("Credential envelope readback failed");}
    if(accounts.items.length!==status.accounts.enabled||status.accounts.credential_ready!==status.accounts.enabled)throw Error("Credential parity failed");
    console.log(JSON.stringify({mode:"shadow",status,credentialReadback:accounts.items.length}));
    return;
  }
  if(state.control.mode!=="active")throw Error("D1 publisher authority has not been activated");
  // Do not import or initialize Firestore until the optional bridge is needed.
  try{
    const status=await d1Request<Readiness>("readiness");
    const {mirrorPublisherReceipts,snapshotPublisher}=await import("@/lib/services/d1-publisher-source");
    await mirrorPublisherReceipts();
    if(!status.lastSnapshot||Date.now()-Date.parse(status.lastSnapshot.captured_at)>3600000||status.accounts.dirty>0)await snapshotPublisher();
  }catch{console.warn("Source staging/mirror unavailable; continue with clean D1-owned inventory.");}
  const result=await executeD1Schedules();
  console.log(JSON.stringify({mode:"d1",...result}));
  try{const {mirrorPublisherReceipts}=await import("@/lib/services/d1-publisher-source");await mirrorPublisherReceipts();}
  catch{console.warn("D1 receipt retained; source mirror deferred.");}
  if(result.failedAccountIds.length||result.noDraftAccountIds.length)process.exitCode=1;
}
main().catch(e=>{console.error("D1 publisher failed:",e instanceof Error&&e.message.startsWith("D1 publisher")?e.message:"runtime_or_precondition_failure");process.exitCode=1;});
