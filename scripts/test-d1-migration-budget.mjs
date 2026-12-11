import assert from "node:assert/strict";
import {documentMigrationEndpoint as endpoint} from "../workers/d1-operational-shadow/document-migration.mjs";
const reservations=new Map(),runs=new Map();
const db={prepare(sql){return {bind(...p){return {
 async run(){
 if(sql.startsWith("INSERT INTO document_migration_budget")){const [day,id]=p;const changes=reservations.has(day)||[...reservations.values()].includes(id)?0:1;if(changes)reservations.set(day,id);return {meta:{changes}};}
 if(sql.startsWith("INSERT INTO document_migration_runs")){runs.set(p[0],"running");return {meta:{changes:1}};}
 if(sql.startsWith("UPDATE document_migration_runs")){runs.set(p.at(-1),"partial");return {meta:{changes:1}};}
 throw Error("unexpected write");
 },
 async first(){if(sql.startsWith("SELECT status"))return {status:runs.get(p[0])};if(sql.includes("COUNT(DISTINCT collection_path)"))return {collections:2,source:7,verified:7};throw Error("unexpected read");}
 };}};}};
async function call(path,body,role="migration"){const r=await endpoint(new Request("https://test.invalid/v1/publisher/migration/"+path,{method:"POST",body:JSON.stringify(body)}),db,role);return {status:r.status,body:await r.json()};}
assert.equal((await call("reserve-read-budget",{runId:"r1"},"source")).status,403);
assert.equal(reservations.size,0);
const first=await call("reserve-read-budget",{runId:"r1"});
assert.equal(first.body.granted,true);assert.equal(first.body.reservedReads,5000);
assert.equal((await call("reserve-read-budget",{runId:"r1"})).body.granted,false);
assert.equal((await call("reserve-read-budget",{runId:"r2"})).body.granted,false);
await call("begin",{runId:"r1"});
const aborted=await call("abort",{runId:"r1",reason:"firestore_quota_exhausted"});
assert.equal(aborted.body.verified,7);assert.equal(runs.get("r1"),"partial");
assert.equal((await call("reserve-read-budget",{runId:"r3"})).body.granted,false);
console.log("migration budget: role, one reservation per Pacific day, fail-closed retries, partial receipt recovery");
