import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {accountEvidenceEndpoint,validateRecord} from "../workers/d1-operational-shadow/account-evidence.mjs";
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const records=new Map(),accounts=[{id:"test-thread",platform:"threads",handle:"sample",character_version:2}];
const db={};
db.prepare=function(sql){return {bind(...p){return {
 async first(){if(sql.includes("publisher_accounts"))return accounts.find(a=>a.id===p[0])??null;return records.get(p[0])??null;},
 async run(){assert.match(sql,/INSERT OR IGNORE INTO account_evidence/);const [id,kind,platform,handle,account_id,observed_at,created_at,payload_json]=p;if(!records.has(id))records.set(id,{id,kind,platform,handle,account_id,observed_at,created_at,payload_json});return {success:true};},
 async all(){if(sql.includes("publisher_accounts"))return {results:accounts.filter(a=>a.platform===p[0]&&a.handle===p[1]).map(a=>({id:a.id}))};
 if(sql.includes("id IN"))return {results:p.map(id=>records.get(id)).filter(r=>r?.kind==="observation")};
 assert.match(sql,/ORDER BY observed_at DESC,id DESC LIMIT \?/);
 let rows=[...records.values()].filter(r=>r.kind===p[0]),i=1;
 if(sql.includes("platform=?")){const value=p[i++];rows=rows.filter(r=>r.platform===value);}
 if(sql.includes("handle=?")){const value=p[i++];rows=rows.filter(r=>r.handle===value);}
 if(sql.includes("observed_at<?")){const [date,again,id]=p.slice(i,i+3);assert.equal(date,again);rows=rows.filter(r=>r.observed_at<date||r.observed_at===date&&r.id<id);}
 return {results:rows.sort((a,b)=>b.observed_at.localeCompare(a.observed_at)||b.id.localeCompare(a.id)).slice(0,p.at(-1))};
 }
 }};}};
async function call(action,body,role="source"){const r=await accountEvidenceEndpoint(new Request("https://test.invalid/v1/publisher/account-evidence/"+action,{method:"POST",body:JSON.stringify(body)}),db,role);return {status:r.status,body:await r.json()};}
const base={platform:"threads",handle:"sample",observed_at:"2026-12-11T00:00:00.000Z",source:"test",source_ref:"test-insights",limitations:"reported not verified",window_label:"28 days",period_start:null,period_end:null,metrics:[{name:"views",value:0,unit:"count",scope:"account"}],facts:[]};
assert.equal(validateRecord("observation",base),true);
assert.equal(validateRecord("observation",{...base,period_start:base.observed_at}),false);
assert.equal(validateRecord("observation",{...base,metrics:[...base.metrics,...base.metrics]}),false);
assert.equal(validateRecord("observation",{...base,metrics:[]}),false);
assert.equal((await call("save-observation",base,"scheduler")).status,403);
assert.equal(records.size,0);
const a=(await call("save-observation",base)).body.item;
assert.equal(a.account_id,"test-thread");assert.equal(a.metrics[0].value,0);assert.equal(a.quality,"reported");assert.equal(a.deployment_authorized,false);
const replay=(await call("save-observation",{...base})).body;assert.equal(replay.replayed,true);assert.equal(replay.item.id,a.id);
const b=(await call("save-observation",{...base,observed_at:"2026-12-12T00:00:00.000Z"})).body.item;assert.notEqual(a.id,b.id);
const ig=(await call("save-observation",{...base,platform:"instagram"})).body.item;assert.equal(ig.account_id,null);
const payload={platform:"threads",handle:"sample",observed_at:base.observed_at,source:"test",source_ref:"analysis",limitations:"not causal",observation_ids:[a.id,ig.id],findings:["different accounts"],hypotheses:[],recommendations:[],counterevidence:[],next_test:[]};
assert.equal((await call("save-analysis",{...payload,observation_ids:[ig.id]})).status,400);
assert.equal((await call("save-analysis",{...payload,observation_ids:["obs_"+"0".repeat(64)]})).status,400);
const analysis=(await call("save-analysis",payload)).body.item;assert.equal(analysis.quality,"inferred");assert.deepEqual(analysis.observation_ids,payload.observation_ids);
const first=(await call("list-observations",{platform:"threads",handle:"sample",limit:1})).body;
assert.equal(first.items[0].id,b.id);assert.equal(first.nextCursor,b.id);
const second=(await call("list-observations",{platform:"threads",handle:"sample",limit:1,cursor:first.nextCursor})).body;
assert.equal(second.items[0].id,a.id);assert.equal(second.nextCursor,null);
assert.equal((await call("list-observations",{platform:"threads",limit:1,cursor:ig.id})).status,400);
const e=(await call("strategy-evidence",{accountId:"test-thread",limit:10})).body;
assert.deepEqual(e.observations.items.map(x=>x.id),[b.id,a.id]);assert.equal(e.analyses.items[0].id,analysis.id);
assert.equal(e.deployment_authorized,false);assert.equal(records.size,4);
console.log("account evidence: authorization, unknown period, zero, dedupe, independent platform, references, pagination and strategy isolation passed");
