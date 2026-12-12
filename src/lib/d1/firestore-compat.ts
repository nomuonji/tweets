import {randomUUID} from "node:crypto";
import {Timestamp} from "firebase-admin/firestore";
import {d1Request,D1PublisherError} from "@/lib/services/d1-runtime-client";
import {encodeValue,encodeAccountDocument,decodeDocument,getField,isRecord,setDocument,updateDocument,type DocData} from "./document-codec";
type Transport=<T>(path:string,body?:unknown)=>Promise<T>;
type Row={id:string;payload_json:string;revision:string;created_at:string;updated_at:string};
type ReadResult={generation:number;row:Row|null};
type QueryResult={generation:number;rows:Row[];order:string[]};
type Filter={field:string;op:string;value:unknown};
type Order={field:string;direction:"asc"|"desc"};
type QuerySpec={collectionPath:string;filters:Filter[];orders:Order[];limit?:number;offset?:number;after?:unknown[];select?:string[]};
type Write={ref:D1DocumentRef;op:"set"|"update"|"create"|"delete";data?:DocData;merge?:boolean};
type Mutation={path:string;id:string;expectedRevision:string|null;op:"set"|"delete";payload?:string;createdAt?:string};
type ReadCheck={path:string;id:string;revision:string|null};
type CollectionCheck={path:string;generation:number};
const MAX_DOCS=50000;
export class D1Conflict extends Error{constructor(){super("D1 document transaction conflict");}}
function splitPath(p:string){const parts=p.split("/");if(!parts.length||parts.some(x=>!x||x==="."||x===".."))throw Error("Invalid document path");return parts;}
function timestamp(s:string){
  const m=s.match(/^(.*?)(?:\.(\d{1,9}))?Z$/);
  if(!m)return Timestamp.fromDate(new Date(s));
  return new Timestamp(Math.floor(Date.parse(m[1]+"Z")/1000),Number((m[2]??"").padEnd(9,"0")));
}
function fieldName(f:unknown):string{
  if(typeof f==="string")return f;
  if(f&&typeof f==="object"){
    const a=f as {_segments?:string[];segments?:string[];isEqual?:(other:unknown)=>boolean};
    const segments=a.segments??a._segments;
    if(Array.isArray(segments)&&segments.every(s=>typeof s==="string"&&!s.includes(".")))return segments.join(".");
  }
  throw Error("Unsupported FieldPath");
}
function effectiveOrders(spec:QuerySpec){
  const order=spec.orders.slice();
  if(!order.length){const f=spec.filters.find(x=>["<","<=",">",">=","!=","not-in"].includes(x.op)&&x.field!=="__name__");if(f)order.push({field:f.field,direction:"asc"});}
  if(!order.some(o=>o.field==="__name__"))order.push({field:"__name__",direction:order[order.length-1]?.direction??"asc"});
  return order;
}
function project(data:DocData,fields?:string[]){
  if(!fields)return data;
  const out:DocData={};
  for(const field of fields){const v=getField(data,field);if(v===undefined)continue;const keys=field.split(".");let cur=out;for(const k of keys.slice(0,-1)){if(!isRecord(cur[k]))cur[k]={};cur=cur[k] as DocData;}cur[keys[keys.length-1]]=v;}
  return out;
}
async function defaultTransport<T>(path:string,body?:unknown):Promise<T>{
  let token:string|undefined;
  if(!process.env.ACTIONS_ID_TOKEN_REQUEST_URL){
    const {headers}=await import("next/headers");
    token=headers().get("x-vercel-oidc-token")??undefined;
    if(!token)throw Error("D1 data workload identity missing");
  }
  return d1Request<T>("data/"+path,body,token);
}
export class D1DocumentSnapshot{
  readonly id:string;readonly exists:boolean;readonly createTime?:Timestamp;readonly updateTime?:Timestamp;
  constructor(readonly ref:D1DocumentRef,readonly row:Row|null,private readonly selected?:string[]){
    this.id=ref.id;this.exists=Boolean(row);if(row){this.createTime=timestamp(row.created_at);this.updateTime=timestamp(row.updated_at);}
  }
  data(){return this.row?project(decodeDocument(this.row.payload_json,this.ref.path,this.row.revision,p=>this.ref.store.doc(p)),this.selected):undefined;}
  dataWithoutCredentials(){if(this.ref.parent.path!=="accounts")throw Error("Account configuration only");return this.row?project(decodeDocument(this.row.payload_json,this.ref.path,this.row.revision,p=>this.ref.store.doc(p),false),this.selected):undefined;}
  get(field:unknown){const value=this.data();return value?getField(value,fieldName(field)):undefined;}
}
export class D1QuerySnapshot{
  readonly docs:D1DocumentSnapshot[];readonly size:number;readonly empty:boolean;
  constructor(readonly query:D1Query,docs:D1DocumentSnapshot[]){this.docs=docs;this.size=docs.length;this.empty=!docs.length;}
  forEach(fn:(snap:D1DocumentSnapshot)=>void){this.docs.forEach(fn);}
}
export class D1Query{
  constructor(readonly store:D1Store,readonly spec:QuerySpec){}
  protected next(p:Partial<QuerySpec>){return new D1Query(this.store,{...this.spec,...p});}
  where(field:unknown,op:string,value:unknown){return this.next({filters:[...this.spec.filters,{field:fieldName(field),op,value:encodeValue(value)}]});}
  orderBy(field:unknown,direction:"asc"|"desc"="asc"){return this.next({orders:[...this.spec.orders,{field:fieldName(field),direction}]});}
  limit(n:number){if(!Number.isSafeInteger(n)||n<1)throw Error("Invalid limit");return this.next({limit:n});}
  offset(n:number){if(!Number.isSafeInteger(n)||n<0)throw Error("Invalid offset");return this.next({offset:n});}
  select(...fields:unknown[]){return this.next({select:fields.map(fieldName)});}
  startAfter(...values:unknown[]){
    if(values.length===1&&values[0] instanceof D1DocumentSnapshot){
      const snap=values[0];if(!snap.exists)throw Error("Cursor document missing");
      const data=snap.data();return this.next({after:effectiveOrders(this.spec).map(o=>encodeValue(o.field==="__name__"?snap.id:getField(data,o.field)))});
    }
    return this.next({after:values.map(encodeValue)});
  }
  async get(){return (await this.store.readQuery(this)).snapshot;}
  count(){return {get:async()=>{const {count}=await this.store.transport<{rows:{count:number}[]}>("query",{...this.spec,count:true}).then(r=>({count:r.rows[0]?.count??0}));return {data:()=>({count})};}};}
}
export class D1CollectionRef extends D1Query{
  readonly path:string;readonly id:string;
  constructor(store:D1Store,path:string){if(splitPath(path).length%2!==1)throw Error("Invalid collection path");super(store,{collectionPath:path,filters:[],orders:[]});this.path=path;this.id=path.split("/").pop()!;}
  doc(id=randomUUID().replace(/-/g,"")){if(splitPath(id).length!==1)throw Error("Invalid document ID");return new D1DocumentRef(this.store,this.path+"/"+id);}
  async add(data:DocData){const ref=this.doc();await ref.create(data);return ref;}
}
export class D1DocumentRef{
  readonly id:string;readonly parent:D1CollectionRef;
  constructor(readonly store:D1Store,readonly path:string){const parts=splitPath(path);if(parts.length%2!==0)throw Error("Invalid document path");this.id=parts.pop()!;this.parent=new D1CollectionRef(store,parts.join("/"));}
  collection(id:string){return new D1CollectionRef(this.store,this.path+"/"+id);}
  async get(){const r=await this.store.readDoc(this);return new D1DocumentSnapshot(this,r.row);}
  set(data:DocData,options?:{merge?:boolean}){return this.store.single({ref:this,op:"set",data,merge:options?.merge===true});}
  update(data:DocData){return this.store.single({ref:this,op:"update",data});}
  create(data:DocData){return this.store.single({ref:this,op:"create",data});}
  delete(){return this.store.single({ref:this,op:"delete"});}
  isEqual(other:unknown){return other instanceof D1DocumentRef&&other.path===this.path&&other.store===this.store;}
}
export class D1Transaction{
  readonly collections=new Map<string,number>();readonly reads=new Map<string,ReadResult>();readonly writes:Write[]=[];
  constructor(readonly store:D1Store){}
  track(path:string,generation:number){const old=this.collections.get(path);if(old!==undefined&&old!==generation)throw new D1Conflict();this.collections.set(path,generation);}
  async get(ref:D1DocumentRef|D1Query){
    if(this.writes.length)throw Error("Transaction reads must precede writes");
    if(ref instanceof D1DocumentRef){const r=await this.store.readDoc(ref);this.track(ref.parent.path,r.generation);this.reads.set(ref.path,r);return new D1DocumentSnapshot(ref,r.row);}
    const r=await this.store.readQuery(ref);this.track(ref.spec.collectionPath,r.generation);return r.snapshot;
  }
  async getAll(...refs:D1DocumentRef[]){return Promise.all(refs.map(r=>this.get(r)));}
  set(ref:D1DocumentRef,data:DocData,options?:{merge?:boolean}){this.writes.push({ref,op:"set",data,merge:options?.merge===true});return this;}
  update(ref:D1DocumentRef,data:DocData){this.writes.push({ref,op:"update",data});return this;}
  create(ref:D1DocumentRef,data:DocData){this.writes.push({ref,op:"create",data});return this;}
  delete(ref:D1DocumentRef){this.writes.push({ref,op:"delete"});return this;}
}
export class D1Batch extends D1Transaction{
  async commit(){return this.store.commit(this);}
}
export class D1Store{
  constructor(readonly transport:Transport=defaultTransport){}
  collection(path:string){return new D1CollectionRef(this,path);}
  doc(path:string){return new D1DocumentRef(this,path);}
  getAll(...refs:D1DocumentRef[]){return Promise.all(refs.map(r=>r.get()));}
  batch(){return new D1Batch(this);}
  readDoc(ref:D1DocumentRef){return this.transport<ReadResult>("get",{collectionPath:ref.parent.path,id:ref.id});}
  async readQuery(query:D1Query){
    const spec=query.spec;let generation:number|undefined;
    const all:D1DocumentSnapshot[]=[];let offset=spec.offset??0;
    // A document-ID order has a type-stable, unique indexed cursor. Keep the
    // original OFFSET semantics for other orders (mixed Firestore value types
    // cannot safely be represented by the current scalar SQL range compiler).
    const orders=effectiveOrders(spec);
    const keyset=orders.length===1&&orders[0].field==="__name__";
    let after=spec.after;
    const total=spec.limit??MAX_DOCS+1;
    while(all.length<total){
      const limit=Math.min(200,total-all.length);
      const r=await this.transport<QueryResult>("query",{...spec,limit,offset,after,...(generation===undefined?{}:{expectedGeneration:generation})});
      if(generation!==undefined&&generation!==r.generation)throw new D1Conflict();generation=r.generation;
      for(const row of r.rows)all.push(new D1DocumentSnapshot(this.collection(spec.collectionPath).doc(row.id),row,spec.select));
      if(keyset&&r.rows.length){after=[r.rows[r.rows.length-1].id];offset=0;}
      else offset+=r.rows.length;
      if(r.rows.length<limit)break;
      if(all.length>MAX_DOCS)throw Error("Query exceeds bounded document limit");
    }
    return {snapshot:new D1QuerySnapshot(query,all),generation:generation??0};
  }
  async single(write:Write){const t=new D1Transaction(this);t.writes.push(write);return this.commit(t);}
  async runTransaction<T>(fn:(tx:D1Transaction)=>Promise<T>,options?:{maxAttempts?:number;readOnly?:boolean}){
    const attempts=options?.maxAttempts??5;
    for(let i=0;i<attempts;i++){
      const t=new D1Transaction(this);
      try{const result=await fn(t);if(options?.readOnly&&t.writes.length)throw Error("Read-only transaction wrote documents");await this.commit(t);return result;}
      catch(e){if(!(e instanceof D1Conflict)&&!(e instanceof D1PublisherError&&e.status===409))throw e;if(i===attempts-1)throw e;}
    }
    throw new D1Conflict();
  }
  async commit(t:D1Transaction){
    const state=await this.transport<{control:{mode:string;epoch:number}}>("status");
    if(state.control.mode!=="active")throw Error("D1 data authority inactive");
    const id=randomUUID(),now=new Date().toISOString();
    const pending=new Map<string,{ref:D1DocumentRef;original:Row|null;data:DocData|null}>();
    for(const w of t.writes){
      let item=pending.get(w.ref.path);
      if(!item){
        const read=t.reads.get(w.ref.path)??await this.readDoc(w.ref);t.track(w.ref.parent.path,read.generation);
        t.reads.set(w.ref.path,read);
        item={ref:w.ref,original:read.row,data:read.row?decodeDocument(read.row.payload_json,w.ref.path,read.row.revision,p=>this.doc(p)):null};pending.set(w.ref.path,item);
      }
      if(w.op==="delete"){item.data=null;continue;}
      if(w.op==="create"&&item.data!==null)throw Error("Document already exists");
      if(w.op==="update"&&item.data===null)throw Error("Document not found");
      if(!w.data||!isRecord(w.data))throw Error("Invalid document write");
      item.data=w.op==="update"?updateDocument(item.data!,w.data):setDocument(item.data,w.data,w.merge===true);
    }
    const checks:{collections:CollectionCheck[];documents:ReadCheck[]}={collections:Array.from(t.collections,([path,generation])=>({path,generation})),documents:Array.from(t.reads,([path,r])=>{const ref=this.doc(path);return {path:ref.parent.path,id:ref.id,revision:r.row?.revision??null};})};
    const mutations:Mutation[]=Array.from(pending.values(),item=>{

      return {path:item.ref.parent.path,id:item.ref.id,expectedRevision:item.original?.revision??null,op:item.data===null?"delete":"set",...(item.data===null?{}:{payload:JSON.stringify(item.ref.parent.path==="accounts"?encodeAccountDocument(item.data,item.ref.path,id):encodeValue(item.data)),createdAt:item.original?.created_at??now})};
    });
    if(!mutations.length&&!checks.collections.length&&!checks.documents.length)return [];
    const body={id,epoch:state.control.epoch,checks,mutations};
    // Retry an uncertain transport with exactly the same commit ID and bytes.
    for(let i=0;i<3;i++){
      try{const r=await this.transport<{ok:boolean;updatedAt?:string}>("commit",body);if(!r.ok)throw new D1Conflict();return mutations.map(()=>({writeTime:timestamp(r.updatedAt??now)}));}
      catch(e){if(e instanceof D1PublisherError&&e.status===409)throw new D1Conflict();if(e instanceof D1Conflict||(e instanceof D1PublisherError&&e.status===429)||i===2)throw e;}
    }
    throw Error("D1 commit unavailable");
  }
}
