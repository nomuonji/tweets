import assert from "node:assert/strict";
import worker, {wakeScheduler,SCHEDULER_CRON} from "../workers/tweets-scheduler-wake/worker.mjs";
const scheduledTime=Date.parse("2026-12-13T00:07:00Z");
const controller={cron:SCHEDULER_CRON,scheduledTime};
const env={GITHUB_SCHEDULER_TOKEN:"synthetic-fixture"};
const now=scheduledTime+1000;
const calls=[];
const success=async(url,options)=>{calls.push({url,options});return new Response(null,{status:204});};
assert.deepEqual(await wakeScheduler(controller,env,success,now),{status:"accepted",scheduledTime});
assert.equal(calls.length,1);
assert.equal(calls[0].url,"https://api.github.com/repos/nomuonji/tweets/actions/workflows/scheduler.yml/dispatches");
assert.equal(calls[0].options.method,"POST");
assert.equal(calls[0].options.redirect,"error");
assert.deepEqual(JSON.parse(calls[0].options.body),{ref:"main"});
for(const [c,e,n,kind] of [
  [{...controller,cron:"* * * * *"},env,now,/unexpected_trigger/],
  [{...controller,scheduledTime:scheduledTime+60000},env,now+60000,/unexpected_trigger/],
  [controller,env,scheduledTime-1,/expired/],
  [controller,env,scheduledTime+900000,/expired/],
  [controller,{},now,/missing_credential/],
  [controller,{GITHUB_SCHEDULER_TOKEN:"bad token"},now,/missing_credential/],
]) await assert.rejects(()=>wakeScheduler(c,e,success,n),kind);
assert.equal(calls.length,1);
for(const status of [401,403,429,500]){
  let attempts=0;
  await assert.rejects(()=>wakeScheduler(controller,env,async()=>{attempts++;return new Response("private body",{status});},now),new RegExp("scheduler_wake_http_"+status));
  assert.equal(attempts,1);
}
let attempts=0;
await assert.rejects(()=>wakeScheduler(controller,env,async()=>{attempts++;throw Error("synthetic-fixture private body");},now),e=>e.message==="scheduler_wake_transport_unconfirmed");
assert.equal(attempts,1);
assert.equal((await worker.fetch(new Request("https://example.invalid/dispatch",{method:"POST"}),env)).status,404);
console.log("Scheduler wake: fixed target, interval expiry, no public trigger, no retry or secret leakage passed.");
