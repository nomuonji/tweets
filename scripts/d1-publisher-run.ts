// Single scheduler entrypoint. After the D1 owner is active there is no
// Firestore publishing fallback, including if the D1 request fails.
import { d1Request,type PublisherState } from "@/lib/services/d1-runtime-client";
import { openCredential } from "@/lib/services/d1-credential-box";
import { executeD1Schedules } from "@/lib/services/d1-publisher-service";
type Readiness={lastSnapshot:{captured_at:string}|null;source:{generation:number;open_mutations:number};accounts:{enabled:number;credential_ready:number;dirty:number}};
async function shadowSnapshot(){
  const {snapshotPublisher}=await import("@/lib/services/d1-publisher-source");
  await snapshotPublisher();
  const status=await d1Request<Readiness>("readiness");
  const accounts=await d1Request<{items:{id:string;credential_box:string}[]}>("accounts");
  for(const a of accounts.items){const t=openCredential(a.id,a.credential_box);if(!t.access_token||!t.user_id)throw Error("Credential envelope readback failed");}
  if(accounts.items.length!==status.accounts.enabled||status.accounts.credential_ready!==status.accounts.enabled||status.accounts.dirty!==0)throw Error("Credential parity or source fence failed");
  console.log(JSON.stringify({mode:"shadow",status,credentialReadback:accounts.items.length}));
  return status;
}
async function activate(){
  // Check the current production URL, not a preview or an immutable old build.
  const probe=await fetch("https://tweets-nomuonjis-projects.vercel.app/api/d1-publisher-readiness",{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
  const guard=await probe.json().catch(()=>({})) as {ok?:boolean;guardVersion?:string};
  if(!probe.ok||!guard.ok||guard.guardVersion!=="publisher-source-fence-v1")throw Error("Production mutation fence not verified");
  const state=await d1Request<PublisherState>("state");
  if(state.control.mode==="active")return;
  if(state.control.mode!=="shadow")throw Error("Publisher owner not in shadow");
  const status=await shadowSnapshot();
  const result=await d1Request<{ok:boolean;control:PublisherState["control"]}>("activate",{epoch:state.control.epoch,generation:status.source.generation,guardVersion:guard.guardVersion});
  if(!result.ok||result.control.mode!=="active")throw Error("D1 owner activation not confirmed");
  console.log(JSON.stringify({operation:"publisher_handover",mode:result.control.mode,epoch:result.control.epoch}));
}
async function main(){
  let state=await d1Request<PublisherState>("state");
  if(process.argv.includes("--shadow")){
    if(state.control.mode!=="shadow")throw Error("Shadow run refuses active authority");
    await shadowSnapshot();return;
  }
  if(state.control.mode==="shadow"&&process.argv.includes("--activate")){
    try{await activate();}
    catch{
      // Legacy is permissible only BEFORE ownership moves, with fresh explicit
      // readback of shadow. Unknown mode or an active owner must never fallback.
      state=await d1Request<PublisherState>("state");
      if(state.control.mode!=="shadow")throw Error("Activation uncertain; legacy refused");
      console.warn("Handover precondition failed; Firestore still verified owner.");
      const {executeDueSchedules}=await import("@/lib/services/scheduler-service");
      const old=await executeDueSchedules();
      console.log(JSON.stringify({mode:"firestore_pre_handover",...old}));
      if(old.failedAccountIds.length||old.noDraftAccountIds.length)process.exitCode=1;
      return;
    }
    state=await d1Request<PublisherState>("state");
  }
  if(state.control.mode!=="active")throw Error("D1 publisher authority has not been activated");
  // FIRST publish using D1 only. Even a slow Firestore outage cannot prevent
  // this cycle's posting. Staging and compatibility mirror run afterwards.
  const result=await executeD1Schedules();
  console.log(JSON.stringify({mode:"d1",...result}));
  try{
    const status=await d1Request<Readiness>("readiness");
    const {mirrorPublisherReceipts,snapshotPublisher}=await import("@/lib/services/d1-publisher-source");
    await mirrorPublisherReceipts();
    if(!status.lastSnapshot||Date.now()-Date.parse(status.lastSnapshot.captured_at)>3600000||status.accounts.dirty>0||result.noDraftAccountIds.length>0)await snapshotPublisher();
  }catch{console.warn("D1 publication state retained; source staging/mirror deferred.");}
  if(result.failedAccountIds.length||result.noDraftAccountIds.length)process.exitCode=1;
}
main().catch(e=>{console.error("D1 publisher failed:",e instanceof Error&&e.message.startsWith("D1 publisher")?e.message:"runtime_or_precondition_failure");process.exitCode=1;});
