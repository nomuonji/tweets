import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {D1PublisherError,d1Request} from "@/lib/services/d1-runtime-client";
import {isDiscoveryD1AdmissionBlocked} from "@/lib/discovery-budget-boundary";
for(const kind of ["data_read_budget_exhausted","data_provider_quota_exhausted"]) {
  assert.equal(isDiscoveryD1AdmissionBlocked(new D1PublisherError(429,kind)),true);
  assert.equal(isDiscoveryD1AdmissionBlocked(new D1PublisherError(503,kind)),false);
}
for(const e of [new Error("429"),{status:429},new D1PublisherError(429,"other"),new D1PublisherError(409,"data_conflict")]) assert.equal(isDiscoveryD1AdmissionBlocked(e),false);
const workflow=readFileSync(".github/workflows/external-discovery.yml","utf8");
assert.match(workflow,/name: Run unified external discovery\s+id: discovery/);
assert.ok(workflow.includes("if: ${{ !cancelled() && steps.discovery.outputs.d1_admission_blocked != 'true' }}"));
const source=readFileSync("scripts/sync-discovery.ts","utf8");
assert.equal(source.match(/if \(isDiscoveryD1AdmissionBlocked\(error\)\) throw error;/g)?.length,3);
assert.ok(source.includes('appendFileSync(process.env.GITHUB_OUTPUT, "d1_admission_blocked=true\\n")'));
console.log("Discovery shared D1 admission boundary regression passed.");


// Exercise the actual HTTP client, not just a manually constructed exception.
// MCP receives the message; preserve the typed status/kind for existing gates.
async function testBudgetTransport(){
  const savedFetch=globalThis.fetch;
  const detail={error:"data_read_budget_exhausted",quotaDay:"2026-12-15",
    resetAt:"2026-12-16T00:00:00.000Z",reservationRows:5000,
    writerPriority:false,providerQuotaVerified:false,secret:"must-not-leak"};
  try{
    let calls=0;
    globalThis.fetch=async()=>{calls++;return Response.json(detail,{status:429});};
    await assert.rejects(()=>d1Request("data/query",{},"fixture"),(e:unknown)=>{
      assert(e instanceof D1PublisherError);
      assert.equal(e.status,429);assert.equal(e.kind,detail.error);
      assert.equal(e.budget?.resetAt,detail.resetAt);
      assert.equal(e.budget?.reservationRows,5000);
      assert.equal(e.budget?.writerPriority,false);
      assert.equal(isDiscoveryD1AdmissionBlocked(e),true);
      assert.match(e.message,/resetAt=2026-12-16T00:00:00.000Z/);
      assert(!e.message.includes("must-not-leak"));
      return true;
    });
    assert.equal(calls,1);
    for(const invalid of [
      {...detail,resetAt:"private-value"},
      {...detail,quotaDay:"2026-02-30"},
      {...detail,reservationRows:1},
      {...detail,writerPriority:"true"},
      {...detail,providerQuotaVerified:true},
      {...detail,error:"data_provider_quota_exhausted"},
      {error:"private-value!"},
      null,
    ]){
      globalThis.fetch=async()=>Response.json(invalid,{status:429});
      await assert.rejects(()=>d1Request("data/query",{},"fixture"),(e:unknown)=>{
        assert(e instanceof D1PublisherError);assert.equal(e.budget,undefined);
        assert(!e.message.includes("private-value"));assert(!e.message.includes("resetAt="));
        return true;
      });
    }
    globalThis.fetch=async()=>Response.json(detail,{status:503});
    await assert.rejects(()=>d1Request("data/query",{},"fixture"),(e:unknown)=>{
      assert(e instanceof D1PublisherError);assert.equal(e.budget,undefined);
      assert.equal(isDiscoveryD1AdmissionBlocked(e),false);return true;
    });
  }finally{globalThis.fetch=savedFetch;}
}
testBudgetTransport().then(()=>console.log("D1 recovery detail transport regression passed."),e=>{console.error(e);process.exitCode=1;});
