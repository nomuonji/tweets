import assert from "node:assert/strict";
import { D1Store } from "../src/lib/d1/firestore-compat";
import { encodeValue } from "../src/lib/d1/document-codec";
import { compileDocumentQuery } from "../workers/d1-operational-shadow/document-query.mjs";
import { getUsableDraftsByAccountId } from "../src/lib/services/firestore.server";
import { fetchTips } from "../src/lib/services/generation-brief-service";
import { belongsToCharacterVersion } from "../src/lib/character-version";
import { D1PublisherError } from "../src/lib/services/d1-runtime-client";
import type { adminDb } from "../src/lib/firebase/admin";
import type { AccountDoc, DraftDoc, Tip } from "../src/lib/types";

const time="2026-12-30T05:00:00.000Z";
type Row={collection:string;id:string;revision:string;created_at:string;updated_at:string;payload_json:string};
function row(collection:string,id:string,data:Record<string,unknown>,raw=false):Row{
  return {collection,id,revision:"r1",created_at:time,updated_at:time,payload_json:JSON.stringify(raw?data:encodeValue(data))};
}
const byteOrder=(a:string,b:string)=>Buffer.compare(Buffer.from(a,"utf8"),Buffer.from(b,"utf8"));
function fixture(rows:Row[],reject=false){
  const queries:any[]=[];
  let returned=0;
  const store=new D1Store(async <T>(op:string,input?:unknown)=>{
    assert.equal(op,"query");
    const body=JSON.parse(JSON.stringify(input??{}));
    const compiled=compileDocumentQuery(body);
    assert.deepEqual(compiled.order,["__name__"]); // unchanged default ID order
    queries.push(body);
    if(reject)throw new D1PublisherError(429,"data_read_budget_exhausted");
    const matches=rows.filter(r=>r.collection===body.collectionPath&&body.filters.every((f:any)=>{
      const value=f.field==="__name__"?r.id:JSON.parse(r.payload_json)[f.field];
      if(f.op==="==")return value===f.value;
      if(f.op==="in")return f.value.some((x:unknown)=>value===x);
      if(f.op==="array-contains")return Array.isArray(value)&&value.includes(f.value);
      throw Error("Unexpected fixture predicate");
    })).sort((a,b)=>byteOrder(a.id,b.id)).filter(r=>!body.after||byteOrder(r.id,body.after[0])>0);
    const page=matches.slice(body.offset??0,(body.offset??0)+body.limit);
    returned+=page.length;
    return {generation:7,rows:page.map(({collection,...r})=>r),order:compiled.order} as T;
  });
  return {store:store as unknown as typeof adminDb,queries,returned:()=>returned};
}
async function oldUsable(store:typeof adminDb,accountId:string,version:number,limit=5){
  const snapshot=await store.collection("drafts").where("target_account_id","==",accountId).get();
  return snapshot.docs.map(doc=>({id:doc.id,...doc.data()}) as DraftDoc)
    .filter(d=>d.status==="draft"||d.status==="scheduled")
    .filter(d=>belongsToCharacterVersion(d,version)).slice(0,Math.max(1,limit));
}
async function oldTips(store:typeof adminDb,account:AccountDoc){
  const selected=account.selectedTipIds??[];
  const byId=new Map<string,Tip>();
  if(selected.length)for(const doc of (await store.collection("tips").where("__name__","in",selected.slice(0,10)).get()).docs)
    byId.set(doc.id,{id:doc.id,...doc.data()} as Tip);
  for(const doc of (await store.collection("tips").where("account_ids","array-contains",account.id).get()).docs)
    byId.set(doc.id,{id:doc.id,...doc.data()} as Tip);
  return Array.from(byId.values());
}
async function main(){
  const accountId="threads_fixture",drafts:Row[]=[];
  for(let i=0;i<450;i++)drafts.push(row("drafts","a"+String(i).padStart(3,"0"),{
    target_account_id:accountId,character_version:2,status:["published","failed","cancelled","processing","Draft"][i%5],text:"Historical "+i
  }));
  for(let i=0;i<8;i++)drafts.push(row("drafts","b"+String(i).padStart(3,"0"),{
    target_account_id:accountId,character_version:1,status:"scheduled",text:"Older version "+i
  }));
  for(let i=0;i<8;i++)drafts.push(row("drafts","c"+String(i).padStart(3,"0"),{
    target_account_id:accountId,character_version:2,status:i%2?"draft":"scheduled",text:"Current "+i,...(i===2?{id:"legacy-payload-alias"}:{})
  }));
  for(const [i,v] of [[0,null],[1,"2"],[2,0],[3,-1],[4,1.5],[5,true]] as const)
    drafts.push(row("drafts","d"+i,{target_account_id:accountId,character_version:v,status:"draft",text:"Legacy "+i}));
  drafts.push(row("drafts","d6",{target_account_id:accountId,status:"scheduled",text:"Missing version"}));
  // This historical encoding is not emitted by the canonical writer for a
  // finite number, but the decoder still accepts it. Do not SQL-filter version.
  drafts.push(row("drafts","d7",{target_account_id:accountId,character_version:{__tweets_d1_type:"number",value:"2"},status:"draft",text:"Tagged finite version"},true));
  for(const [id,status] of [["null",null],["numeric",2],["array",["draft"]],["object",{status:"draft"}],["empty",""]] as const)
    drafts.push(row("drafts","e-"+id,{target_account_id:accountId,status,character_version:2}));
  drafts.push(row("drafts","e-missing",{target_account_id:accountId,character_version:2}));
  drafts.push(row("drafts","f-foreign",{target_account_id:"other_account",character_version:2,status:"draft"}));
  let oldReads=0,newReads=0,oldRequests=0,newRequests=0;
  for(const version of [1,2,3])for(const limit of [0,1,5,10,12,2.7]){
    const old=fixture(drafts),optimized=fixture(drafts);
    const expected=await oldUsable(old.store,accountId,version,limit);
    const result=await getUsableDraftsByAccountId(accountId,version,limit,optimized.store);
    assert.deepEqual(result,expected,"all local version/default/limit semantics preserved");
    assert.ok(optimized.queries.every(q=>q.filters.length===2&&q.filters[0].field==="target_account_id"&&q.filters[1].field==="status"&&q.filters[1].op==="in"));
    assert.ok(optimized.returned()<old.returned());
    assert.ok(optimized.queries.length<old.queries.length);
    if(version===2&&limit===5){oldReads=old.returned();newReads=optimized.returned();oldRequests=old.queries.length;newRequests=optimized.queries.length;}
  }
  const inventory=fixture(drafts);
  assert.ok((await getUsableDraftsByAccountId(accountId,2,12,inventory.store)).some(d=>d.text==="Tagged finite version"));
  assert.ok((await getUsableDraftsByAccountId(accountId,1,30,inventory.store)).some(d=>d.text==="Legacy 1"));
  const tips=[
    row("tips","a",{title:"a",text:"linked a",account_ids:[accountId]}),
    row("tips","b",{id:"duplicate-payload-id",title:"b",text:"linked b",account_ids:[accountId]}),
    row("tips","c",{id:"duplicate-payload-id",title:"c",text:"selected c",account_ids:["other"]}),
    row("tips","d",{title:"d",text:"selected d"}),
    row("tips","\ue000",{title:"BMP",text:"selected BMP"}),
    row("tips","𐀀",{title:"astral",text:"linked astral",account_ids:[accountId]}),
    row("tips","z",{title:"z",text:"linked-only",account_ids:[accountId]}),
    row("tips","y",{title:"y",text:"other",account_ids:["other"]}),
  ];
  const account=(ids:string[])=>({id:accountId,selectedTipIds:ids} as AccountDoc);
  const cases=[
    {ids:["𐀀","b","a"],queries:[2,1],rows:[7,4]},
    {ids:["𐀀","c","b","\ue000","missing","c"],queries:[2,2],rows:[8,6]},
    {ids:["d","y"],queries:[2,2],rows:[6,6]},
    {ids:[],queries:[1,1],rows:[4,4]},
    {ids:["missing","a","a","c","b","b","𐀀","𐀀","\ue000","missing2","d"],queries:[2,2],rows:[9,6]},
  ];
  for(const item of cases){
    const old=fixture(tips),optimized=fixture(tips);
    const expected=await oldTips(old.store,account(item.ids));
    const result=await fetchTips(account(item.ids),optimized.store);
    assert.deepEqual(result,expected,"physical ID union order and selected-first presentation unchanged");
    assert.deepEqual([old.queries.length,optimized.queries.length],item.queries);
    assert.deepEqual([old.returned(),optimized.returned()],item.rows);
    const direct=optimized.queries.find(q=>q.filters[0].field==="__name__");
    if(direct)assert.ok(direct.filters[0].value.every((id:string)=>!["a","b","𐀀","z"].includes(id)));
  }
  const failed=fixture(tips,true);
  await assert.rejects(fetchTips(account(["a"]),failed.store),error=>error instanceof D1PublisherError&&error.status===429);
  assert.equal(failed.queries.length,1,"no fallback/retry on quota failure");
  const failInv=fixture(drafts,true);
  await assert.rejects(getUsableDraftsByAccountId(accountId,2,5,failInv.store),error=>error instanceof D1PublisherError&&error.status===429);
  assert.equal(failInv.queries.length,1);
  console.log("Generation service read fixture:",JSON.stringify({inventory:{oldRequests,newRequests,oldReturned:oldReads,newReturned:newReads},tipsAllLinked:{oldRequests:2,newRequests:1,oldReturned:7,newReturned:4}}));
  console.log("Generation read efficiency: exact open states, legacy local versions and limits, physical tip order/aliases, and quota failure propagation passed.");
}
void main().catch(e=>{console.error(e);process.exitCode=1;});
