import assert from "node:assert/strict";
import {compileDocumentQuery} from "../workers/d1-operational-shadow/document-query.mjs";
const q=compileDocumentQuery({collectionPath:"posts",filters:[{field:"account_id",op:"==",value:"x' OR 1=1"},{field:"status",op:"in",value:["ready","done"]}],orders:[{field:"created_at",direction:"desc"}],after:["2026-12-01","p1"],limit:50});
assert(!q.sql.includes("x' OR 1=1"));assert(q.params.includes("x' OR 1=1"));assert.deepEqual(q.order,["created_at","__name__"]);
for(const field of ["name') OR 1=1 --","x;DROP TABLE","__proto__.x[0]"])assert.throws(()=>compileDocumentQuery({collectionPath:"posts",filters:[{field,op:"==",value:"x"}]}));
assert.throws(()=>compileDocumentQuery({collectionPath:"posts/doc"}));
const n=compileDocumentQuery({collectionPath:"x",filters:[{field:"a",op:"==",value:null}]});assert(n.sql.includes("='null'"));
const a=compileDocumentQuery({collectionPath:"x",filters:[{field:"a",op:"array-contains",value:"a"}]});assert(a.sql.includes("json_each("));
assert.throws(()=>compileDocumentQuery({collectionPath:"x",limit:501}));
assert.throws(()=>compileDocumentQuery({collectionPath:"x",filters:[{field:"a",op:"raw",value:"x"}]}));
const recent={collectionPath:"posts",filters:[{field:"account_id",op:"==",value:"x' OR 1=1"},{field:"created_at",op:">=",value:"1970-01-01T00:00:00Z"}],orders:[{field:"created_at",direction:"desc"}],limit:100};
const top=compileDocumentQuery(recent,"data_live_documents");
assert(top.sql.includes("FROM data_documents d WHERE"));
assert(top.sql.includes("FROM document_shadow s WHERE"));
assert(top.sql.includes("AND NOT EXISTS(SELECT 1 FROM data_documents d WHERE d.collection_path=s.collection_path AND d.id=s.id) AND NOT EXISTS(SELECT 1 FROM data_deleted_documents t WHERE t.collection_path=s.collection_path AND t.id=s.id) ORDER BY"));
assert(!top.sql.includes(recent.filters[0].value));
assert.deepEqual(top.params,["posts",recent.filters[0].value,recent.filters[1].value,100,"posts",recent.filters[0].value,recent.filters[1].value,100,100,0]);
assert.deepEqual(top.order,["created_at","__name__"]);
const withVersion=compileDocumentQuery({...recent,filters:[...recent.filters,{field:"character_version",op:"==",value:2}]},"data_live_documents");
assert(withVersion.sql.includes("UNION ALL"));assert.equal(withVersion.params.filter(x=>x===2).length,2);
for(const invalid of [
  {...recent,collectionPath:"drafts"}, {...recent,collectionPath:"accounts"},
  {...recent,count:true}, {...recent,after:["2026-12-01","a"]}, {...recent,offset:1},
  {...recent,limit:201}, {...recent,limit:undefined}, {...recent,orders:[{field:"created_at",direction:"asc"}]},
  {...recent,orders:[...recent.orders,{field:"__name__",direction:"asc"}]},
  {...recent,filters:recent.filters.slice(0,1)},
  {...recent,filters:[...recent.filters,recent.filters[0]]},
  {...recent,filters:[...recent.filters,{field:"character_version",op:"==",value:"2"}]},
  {...recent,filters:[...recent.filters,{field:"status",op:"==",value:"published"}]},
  {...recent,filters:[{...recent.filters[0],value:2},recent.filters[1]]},
  {...recent,filters:[recent.filters[0],{...recent.filters[1],op:">"}]}
])assert(compileDocumentQuery(invalid,"data_live_documents").sql.includes("FROM data_live_documents"),JSON.stringify(invalid));
for(const limit of [0,-1,501])assert.throws(()=>compileDocumentQuery({...recent,limit},"data_live_documents"));
assert(!compileDocumentQuery(recent,"document_shadow").sql.includes("UNION ALL"));
assert(!compileDocumentQuery(recent,"data_documents").sql.includes("UNION ALL"));
console.log("Parameterized D1 document query and unsafe input regressions passed.");
