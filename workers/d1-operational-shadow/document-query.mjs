// Build only fixed-shape, parameterized document queries. No caller SQL.
const FIELD=/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){0,7}$/;
const ID=/^[^/\x00-\x1f]{1,1500}$/u;
export function pathOk(p){return typeof p==="string"&&p.length<=6000&&p.split("/").length%2===1&&p.split("/").every(x=>ID.test(x));}
export function idOk(p){return typeof p==="string"&&ID.test(p);}
function field(f){
  if(f==="__name__")return {expr:"id",type:"'text'",id:true};
  if(typeof f!=="string"||!FIELD.test(f))throw Error("unsupported_field");
  // The strict identifier grammar above makes the SQL literal safe and lets
  // SQLite use matching expression indexes.
  const j="'$."+f+"'";
  return {expr:"json_extract(payload_json,"+j+")",type:"json_type(payload_json,"+j+")",id:false};
}
function encoded(v){
  if(v===null)return {type:"null",value:null};
  if(typeof v==="boolean")return {type:v?"true":"false",value:v?1:0};
  if(typeof v==="number"&&Number.isFinite(v))return {type:Number.isInteger(v)?"integer":"real",value:v};
  if(typeof v==="string")return {type:"text",value:v};
  if(v&&typeof v==="object")return {type:Array.isArray(v)?"array":"object",value:JSON.stringify(v)};
  throw Error("unsupported_value");
}
function equal(f,v,params,expr=f.expr,type=f.type){
  const e=encoded(v);
  if(f.id&&e.type!=="text")throw Error("invalid_document_id_operand");
  if(e.type==="null")return type+"='null'";
  params.push(e.value);
  const t=e.type==="integer"||e.type==="real"?"("+type+" IN ('integer','real'))":type+"='"+e.type+"'";
  return "("+t+" AND "+expr+"=?)";
}
function comparison(f,op,v,params){
  const e=encoded(v);
  if(!["text","integer","real"].includes(e.type))throw Error("unsupported_range_value");
  params.push(e.value);
  return "("+(e.type==="text"?f.type+"='text'":f.type+" IN ('integer','real')")+" AND "+f.expr+op+"?)";
}
export function compileDocumentQuery(input,table="data_documents"){
  if(!["data_documents","document_shadow","data_live_documents"].includes(table)||!pathOk(input.collectionPath))throw Error("invalid_collection");
  const filters=input.filters??[],orders=input.orders??[];
  if(!Array.isArray(filters)||filters.length>12||!Array.isArray(orders)||orders.length>4)throw Error("invalid_query");
  const params=[input.collectionPath],clauses=["collection_path=?"];
  for(const item of filters){
    const f=field(item.field),op=item.op,v=item.value;
    if(op==="==")clauses.push(equal(f,v,params));
    else if(op==="!=")clauses.push(v===null?"0":"("+f.type+" IS NOT NULL AND NOT "+equal(f,v,params)+")");
    else if(["<","<=",">",">="].includes(op))clauses.push(comparison(f,op,v,params));
    else if(op==="in"||op==="not-in"){
      if(!Array.isArray(v)||v.length<1||v.length>30)throw Error("invalid_in");
      const parts=v.map(x=>equal(f,x,params));
      clauses.push(op==="in"?"("+parts.join(" OR ")+")":v.includes(null)?"0":"("+f.type+" IS NOT NULL AND "+f.type+"<>'null' AND NOT ("+parts.join(" OR ")+"))");
    }else if(op==="array-contains"||op==="array-contains-any"){
      if(f.id)throw Error("invalid_array_field");
      const vals=op==="array-contains"?[v]:v;
      if(!Array.isArray(vals)||vals.length<1||vals.length>30)throw Error("invalid_array_operand");
      const parts=vals.map(x=>equal({id:false},x,params,"j.value","j.type"));
      clauses.push("("+f.type+"='array' AND EXISTS(SELECT 1 FROM json_each("+f.expr+") j WHERE "+parts.join(" OR ")+"))");
    }else throw Error("unsupported_operator");
  }
  const order=orders.map(o=>{if(!["asc","desc"].includes(o.direction))throw Error("invalid_order");return {...field(o.field),field:o.field,direction:o.direction};});
  if(!order.length){
    const inequality=filters.find(f=>["<","<=",">",">=","!=","not-in"].includes(f.op)&&f.field!=="__name__");
    if(inequality)order.push({...field(inequality.field),field:inequality.field,direction:"asc"});
  }
  if(!order.some(o=>o.id))order.push({...field("__name__"),field:"__name__",direction:order[order.length-1]?.direction??"asc"});
  for(const o of order)if(!o.id)clauses.push(o.type+" IS NOT NULL");
  if(input.after!==undefined){
    const after=input.after;
    if(!Array.isArray(after)||after.length<1||after.length>order.length)throw Error("invalid_cursor");
    const groups=[];
    for(let i=0;i<after.length;i++){
      const terms=[];
      for(let j=0;j<i;j++)terms.push(equal(order[j],after[j],params));
      terms.push(comparison(order[i],order[i].direction==="desc"?"<":">",after[i],params));
      groups.push("("+terms.join(" AND ")+")");
    }
    clauses.push("("+groups.join(" OR ")+")");
  }
  const limit=input.limit??200,offset=input.offset??0;
  if(!Number.isSafeInteger(limit)||limit<1||limit>(input.count===true?50000:500)||!Number.isSafeInteger(offset)||offset<0||offset>50000)throw Error("invalid_limit");
  if(params.length+2>100)throw Error("parameter_budget");
  const where=clauses.join(" AND "),ordering=order.map(o=>o.expr+" "+o.direction.toUpperCase()).join(",");
  const select=table==="document_shadow"?"id,payload_json,source_update_time AS revision,source_create_time AS created_at,source_update_time AS updated_at":"id,payload_json,revision,created_at,updated_at";
  if(input.count===true){
    if(input.limit===undefined&&offset===0)return {sql:"SELECT COUNT(*) AS count FROM "+table+" WHERE "+where,params,order:order.map(o=>o.field)};
    return {sql:"SELECT COUNT(*) AS count FROM (SELECT id FROM "+table+" WHERE "+where+" ORDER BY "+ordering+" LIMIT ? OFFSET ?)",params:[...params,input.limit??-1,offset],order:order.map(o=>o.field)};
  }
  // The live view's UNION sorts all matching history before applying LIMIT.
  // For this exact bounded recent-post shape, each disjoint live branch needs
  // at most N eligible rows. Apply the view's overlay/tombstone suppression
  // BEFORE limiting its baseline branch, then merge/sort with the same order.
  // Both order columns and scalar predicates are exactly those supported by
  // the existing account/date indexes (0012). No schema or admission change.
  const account=filters.filter(f=>f.field==="account_id"&&f.op==="=="&&typeof f.value==="string");
  const date=filters.filter(f=>f.field==="created_at"&&f.op===">="&&typeof f.value==="string");
  const versions=filters.filter(f=>f.field==="character_version"&&f.op==="=="&&Number.isSafeInteger(f.value));
  if(table==="data_live_documents"&&input.collectionPath==="posts"&&
     input.after===undefined&&offset===0&&Number.isInteger(input.limit)&&limit<=200&&
     orders.length===1&&orders[0].field==="created_at"&&orders[0].direction==="desc"&&
     account.length===1&&date.length===1&&versions.length<=1&&filters.length===2+versions.length){
    // These are the two non-operational branches of data_live_documents
    // (0009); accounts/drafts cannot contribute to the literal posts scope.
    // Keep exact projection fields, including immutable shadow timestamps.
    const shadowSelect="id,payload_json,source_update_time AS revision,source_create_time AS created_at,source_update_time AS updated_at";
    const overlay="SELECT "+select+" FROM data_documents d WHERE "+where+" ORDER BY "+ordering+" LIMIT ?";
    const baseline="SELECT "+shadowSelect+" FROM document_shadow s WHERE "+where+
      " AND NOT EXISTS(SELECT 1 FROM data_documents d WHERE d.collection_path=s.collection_path AND d.id=s.id)"+
      " AND NOT EXISTS(SELECT 1 FROM data_deleted_documents t WHERE t.collection_path=s.collection_path AND t.id=s.id)"+
      " ORDER BY "+ordering+" LIMIT ?";
    return {sql:"SELECT "+select+" FROM (SELECT * FROM ("+overlay+") UNION ALL SELECT * FROM ("+baseline+")) ORDER BY "+ordering+" LIMIT ? OFFSET ?",
      params:[...params,limit,...params,limit,limit,offset],order:order.map(o=>o.field)};
  }
  return {sql:"SELECT "+select+" FROM "+table+" WHERE "+where+" ORDER BY "+ordering+" LIMIT ? OFFSET ?",params:[...params,limit,offset],order:order.map(o=>o.field)};
}
