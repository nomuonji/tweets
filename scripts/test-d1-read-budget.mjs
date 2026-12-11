import assert from "node:assert/strict";
import {isBudgeted,reserveReadBudget,settleReadBudget,batchUsage,DAILY_LIMIT,RESERVE_ROWS} from "../workers/d1-operational-shadow/read-budget.mjs";
import {dataEndpoint} from "../workers/d1-operational-shadow/data-store.mjs";
const days=new Map();let queryCalls=0;
const db={prepare(sql){return {bind(...p){return {async run(){
  if(sql.startsWith("INSERT INTO data_read_budget")){
    const [day,amount,cap]=p,old=days.get(day)??0;
    if(old+amount>cap)return {meta:{changes:0}};
    days.set(day,old+amount);return {meta:{changes:1}};
  }
  if(sql.startsWith("UPDATE data_read_budget")){
    const [delta,day,min]=p,old=days.get(day);
    if(old<min)throw Error("invalid settlement");
    days.set(day,old+delta);return {meta:{changes:1}};
  }
  throw Error("unexpected SQL");
},async first(){return {mode:"active",epoch:2};}};}};},async batch(){
  queryCalls++;
  return [{results:[{generation:0}],meta:{rows_read:1,rows_written:0}},{results:[],meta:{rows_read:19,rows_written:0}}];
}};
const now=new Date("2026-12-11T23:59:59Z");
const reservations=await Promise.all(Array.from({length:10},()=>reserveReadBudget(db,now)));
assert.equal(reservations.filter(Boolean).length,DAILY_LIMIT/RESERVE_ROWS);
assert.equal(days.get("2026-12-11"),DAILY_LIMIT);
await settleReadBudget(db,reservations[0],{rowsRead:10});
assert.equal(days.get("2026-12-11"),DAILY_LIMIT-RESERVE_ROWS+200);
assert.equal(await reserveReadBudget(db,now),null);
await settleReadBudget(db,reservations[1],{rowsRead:null});
assert.equal(days.get("2026-12-11"),DAILY_LIMIT-RESERVE_ROWS+200);
assert(await reserveReadBudget(db,new Date("2026-12-12T00:00:00Z")));
assert.deepEqual(batchUsage([{meta:{rows_read:2,rows_written:0}},{meta:{rows_read:3,rows_written:1}}]),{rowsRead:5,rowsWritten:1});
assert.equal(batchUsage([{meta:{rows_read:2}},{}]).rowsRead,null);
assert.equal(isBudgeted("scheduler","query","posts"),false);
assert.equal(isBudgeted("refresh","commit"),false);
assert.equal(isBudgeted("source","query","drafts"),false);
assert.equal(isBudgeted("data","query","external_post_observations"),true);
const today=new Date().toISOString().slice(0,10);
days.set(today,DAILY_LIMIT);
const request=collectionPath=>new Request("https://example.invalid/v1/publisher/data/query",{method:"POST",body:JSON.stringify({collectionPath,limit:1})});
assert.equal((await dataEndpoint(request("external_posts"),db,"data")).status,429);
assert.equal(queryCalls,0);
assert.equal((await dataEndpoint(request("drafts"),db,"source")).status,200);
assert.equal((await dataEndpoint(request("external_posts"),db,"scheduler")).status,200);
assert.equal(queryCalls,2);
console.log("D1 admission: concurrent reservation, UTC reset, unknown spend, and publisher-priority regressions passed.");
