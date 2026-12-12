import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {D1PublisherError} from "@/lib/services/d1-runtime-client";
import {isDiscoveryD1AdmissionBlocked,shouldPrepareResearch} from "@/lib/discovery-budget-boundary";
for(const kind of ["data_read_budget_exhausted","data_provider_quota_exhausted"]) {
  assert.equal(isDiscoveryD1AdmissionBlocked(new D1PublisherError(429,kind)),true);
  assert.equal(isDiscoveryD1AdmissionBlocked(new D1PublisherError(503,kind)),false);
}
for(const e of [new Error("429"),{status:429},new D1PublisherError(429,"other"),new D1PublisherError(409,"data_conflict")]) assert.equal(isDiscoveryD1AdmissionBlocked(e),false);
assert.equal(shouldPrepareResearch(false,"true"),false);
assert.equal(shouldPrepareResearch(false,undefined),true);
assert.equal(shouldPrepareResearch(false,"false"),true);
assert.equal(shouldPrepareResearch(true,undefined),false);
const workflow=readFileSync(".github/workflows/external-discovery.yml","utf8");
assert.match(workflow,/name: Run unified external discovery\s+id: discovery/);
assert.ok(workflow.includes("if: ${{ !cancelled() && steps.discovery.outputs.d1_admission_blocked != 'true' }}"));
const source=readFileSync("scripts/sync-discovery.ts","utf8");
assert.equal(source.match(/if \(isDiscoveryD1AdmissionBlocked\(error\)\) throw error;/g)?.length,3);
assert.ok(source.includes('appendFileSync(process.env.GITHUB_OUTPUT, "d1_admission_blocked=true\\n")'));
console.log("Discovery shared D1 admission boundary regression passed.");
