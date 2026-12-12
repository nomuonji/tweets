import assert from "node:assert/strict";
import {runBudgetBoundedAccounts} from "@/lib/sync-budget-boundary";
async function main(){
  const visited:string[]=[];
  const result=await runBudgetBoundedAccounts(["a","b","c","d"],async id=>{
    visited.push(id);
    return {id,stored:id==="a"?2:0,error:id==="b"?"individual failure":id==="c"?"D1 429":undefined,d1AdmissionBlocked:id==="c",deferred:false};
  },id=>({id,stored:0,error:"deferred",d1AdmissionBlocked:true,deferred:true}));
  assert.deepEqual(visited,["a","b","c"]);
  assert.equal(result[0].stored,2);
  assert.equal(result[1].d1AdmissionBlocked,false);
  assert.equal(result[3].deferred,true);
  assert.deepEqual(result.map(r=>r.id),["a","b","c","d"]);
  const none=await runBudgetBoundedAccounts<string,{d1AdmissionBlocked?:boolean}>([],async()=>{throw Error("unexpected fetch")},()=>{throw Error("unexpected defer")});
  assert.deepEqual(none,[]);
  console.log("Sync sequence continues after local errors and stops before additional external fetches after shared D1 rejection.");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
