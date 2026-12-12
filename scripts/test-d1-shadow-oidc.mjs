import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { verifyGitHubToken, validClaims, verifiedDataBudgetRole } from "../workers/d1-operational-shadow/worker.mjs";
import worker from "../workers/d1-operational-shadow/worker.mjs";
if(!globalThis.crypto) globalThis.crypto=webcrypto;
const pair=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
const jwk=await crypto.subtle.exportKey("jwk",pair.publicKey);
Object.assign(jwk,{kid:"fixture",alg:"RS256",use:"sig"});
const encode=v=>Buffer.from(JSON.stringify(v)).toString("base64url");
const now=1000000;
const claims={iss:"https://token.actions.githubusercontent.com",aud:"https://tweets-operational-shadow.youfree731.workers.dev",sub:"repo:nomuonji/tweets:ref:refs/heads/main",repository:"nomuonji/tweets",repository_id:"1080860740",repository_owner_id:"63096515",ref:"refs/heads/main",workflow_ref:"nomuonji/tweets/.github/workflows/d1-operational-validation.yml@refs/heads/main",event_name:"push",runner_environment:"github-hosted",iat:now-1,nbf:now-1,exp:now+299};
async function sign(c,h={alg:"RS256",kid:"fixture"}){
 const s=encode(h)+"."+encode(c);
 return s+"."+Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",pair.privateKey,new TextEncoder().encode(s))).toString("base64url");
}
const cases=[
 ["valid",claims,true],
 ["repository",{...claims,repository_id:"999"},false],
 ["audience",{...claims,aud:"other"},false],
 ["pull_request",{...claims,event_name:"pull_request"},false],
 ["workflow",{...claims,workflow_ref:"wrong"},false],
 ["expired",{...claims,exp:now-1},false],
 ["branch",{...claims,ref:"refs/heads/preview"},false],
 ["immutable subject",{...claims,sub:"repo:nomuonji@63096515/tweets@1080860740:ref:refs/heads/main"},true],
];
for(const [label,c,expected] of cases) assert.equal(await verifyGitHubToken(await sign(c),async()=>[jwk],now),expected,label);
const scheduledMigration={...claims,workflow_ref:"nomuonji/tweets/.github/workflows/d1-data-migration.yml@refs/heads/main",event_name:"schedule"};
assert.equal(await verifyGitHubToken(await sign(scheduledMigration),async()=>[jwk],now,"migration"),true);
assert.equal(await verifyGitHubToken(await sign(scheduledMigration),async()=>[jwk],now,"validation"),false);
assert.equal(await verifyGitHubToken(await sign({...scheduledMigration,ref:"refs/heads/untrusted"}),async()=>[jwk],now,"migration"),false);
assert.equal(await verifyGitHubToken(await sign({...scheduledMigration,event_name:"pull_request"}),async()=>[jwk],now,"migration"),false);
const good=await sign(claims);const parts=good.split(".");parts[2]=(parts[2][0]==="A"?"B":"A")+parts[2].slice(1);
assert.equal(await verifyGitHubToken(parts.join("."),async()=>[jwk],now),false);
assert.equal(await verifyGitHubToken(await sign(claims,{alg:"none",kid:"fixture"}),async()=>[jwk],now),false);
const r=await worker.fetch(new Request("https://example.invalid/v1/shadow/status"),{DB:{batch(){throw Error("unauthorized DB access")}}});
assert.equal(r.status,401);
console.log("15 OIDC and unauthorized access regression cases passed.");

const schedulerWorkflow=readFileSync(new URL("../.github/workflows/scheduler.yml",import.meta.url),"utf8");
const guard=schedulerWorkflow.split("\n").find(line=>line.trimStart().startsWith("if: "));
assert.ok(guard,"scheduler guard missing");
assert.match(guard,/github\.ref == 'refs\/heads\/main'/);
assert.match(guard,/github\.event\.workflow_run\.event == 'schedule'/);
assert.match(guard,/github\.event\.workflow_run\.head_branch == 'main'/);
assert.match(guard,/github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
assert.match(guard,/conclusion == 'success' \|\| github\.event\.workflow_run\.conclusion == 'failure' \|\| github\.event\.workflow_run\.conclusion == 'timed_out'/);
assert.match(schedulerWorkflow,/cron: "7,22,37,52 \* \* \* \*"/);
assert.match(schedulerWorkflow,/cancel-in-progress: false/);
const schedulerClaims={...claims,workflow_ref:"nomuonji/tweets/.github/workflows/scheduler.yml@refs/heads/main",event_name:"workflow_run"};
assert.equal(await verifyGitHubToken(await sign(schedulerClaims),async()=>[jwk],now,"scheduler"),true);
assert.equal(await verifyGitHubToken(await sign({...schedulerClaims,event_name:"pull_request"}),async()=>[jwk],now,"scheduler"),false);
assert.equal(await verifyGitHubToken(await sign({...schedulerClaims,repository_id:"999"}),async()=>[jwk],now,"scheduler"),false);
console.log("Scheduler recovery guard, unchanged cadence, and OIDC boundary verified.");

const relayClaims={...claims,workflow_ref:"nomuonji/tweets/.github/workflows/buzz-harness-relay.yml@refs/heads/main",event_name:"schedule"};
assert.equal(await verifyGitHubToken(await sign(relayClaims),async()=>[jwk],now,"data"),true);
assert.equal(verifiedDataBudgetRole(relayClaims),"relay");
const researchClaims={...relayClaims,workflow_ref:"nomuonji/tweets/.github/workflows/external-discovery.yml@refs/heads/main"};
assert.equal(await verifyGitHubToken(await sign(researchClaims),async()=>[jwk],now,"data"),true);
assert.equal(verifiedDataBudgetRole(researchClaims),"data");
assert.equal(await verifyGitHubToken(await sign({...relayClaims,event_name:"pull_request"}),async()=>[jwk],now,"data"),false);
assert.equal(await verifyGitHubToken(await sign({...relayClaims,repository_id:"999"}),async()=>[jwk],now,"data"),false);
