import assert from "node:assert/strict";
import { optionalOwnedContext } from "../src/lib/generation-work-context";
async function main(){
  const quota = new Error("quota");
  let calls=0;
  const load=async()=>{calls++;return {candidates:[1]};};
  const isQuota=(error:unknown)=>error===quota;
  assert.deepEqual(await optionalOwnedContext(0,load,isQuota),{status:"not_needed",data:null});
  assert.equal(calls,0);
  assert.deepEqual(await optionalOwnedContext(2,load,isQuota),{status:"available",data:{candidates:[1]}});
  assert.equal(calls,1);
  assert.deepEqual(await optionalOwnedContext(1,async()=>{throw quota;},isQuota),{status:"research_budget_exhausted",data:null});
  const other=new Error("invalid auth");
  await assert.rejects(optionalOwnedContext(1,async()=>{throw other;},isQuota),error=>error===other);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
