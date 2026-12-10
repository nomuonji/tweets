// Only the trusted workflow uses its short-lived workload identity. Do not log tokens or draft text.
import assert from "node:assert/strict";
import { verifyGitHubToken, validClaims } from "../workers/d1-operational-shadow/worker.mjs";
const base="https://tweets-operational-shadow.youfree731.workers.dev";
const anonymous=await fetch(base+"/v1/shadow/status",{redirect:"error"});
assert.equal(anonymous.status,401);
const requestUrl=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
requestUrl.searchParams.set("audience",base);
const issued=await fetch(requestUrl,{headers:{Authorization:"Bearer "+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},redirect:"error"});
assert.equal(issued.ok,true,"OIDC issuance failed");
const {value}=await issued.json();
assert.equal(typeof value,"string");
const [header,body]=value.split(".").slice(0,2).map(s=>JSON.parse(Buffer.from(s,"base64url").toString("utf8")));
const now=Math.floor(Date.now()/1000);
const checks={
 issuer:body.iss==="https://token.actions.githubusercontent.com", audience:body.aud===base,
 subject:["repo:nomuonji/tweets:ref:refs/heads/main","repo:nomuonji@63096515/tweets@1080860740:ref:refs/heads/main"].includes(body.sub),
 repository:body.repository==="nomuonji/tweets", repositoryId:body.repository_id==="1080860740", ownerId:body.repository_owner_id==="63096515",
 branch:body.ref==="refs/heads/main", workflow:body.workflow_ref==="nomuonji/tweets/.github/workflows/d1-operational-validation.yml@refs/heads/main",
 event:["push","workflow_dispatch"].includes(body.event_name), runner:body.runner_environment==="github-hosted",
 exp: Number.isInteger(body.exp)&&body.exp>now, iat:Number.isInteger(body.iat)&&body.iat<=now+30,
 nbf:Number.isInteger(body.nbf)&&body.nbf<=now+30, lifetime:body.exp>body.iat&&body.exp-body.iat<=600,
 rs256:header.alg==="RS256", claims:validClaims(body,now), signatureAndClaims:await verifyGitHubToken(value)
};
console.log("OIDC diagnostic predicates only",JSON.stringify(checks));
const live=await fetch(base+"/v1/shadow/status",{headers:{Authorization:"Bearer "+value},redirect:"error"});
assert.equal(live.status,200,"authenticated shadow query failed");
const data=await live.json();
assert.equal(data.version,"operational-shadow-oidc-v1");
assert.equal(data.authority,"firestore");
assert.equal(data.publishEnabled,false);
assert.equal(data.overlap,0);
assert.ok(data.accounts.length>0);
assert.ok(Number.isInteger(data.draftCount));
const blocked=await fetch(base+"/v1/shadow/status",{method:"POST",headers:{Authorization:"Bearer "+value},redirect:"error"});
assert.equal(blocked.status,405);
console.log(JSON.stringify({status:"ok",draftCount:data.draftCount,accounts:data.accounts.length,receiptCount:data.receiptCount,overlap:data.overlap,publishEnabled:false}));
