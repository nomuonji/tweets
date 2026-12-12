import {Timestamp,GeoPoint} from "firebase-admin/firestore";
import {encode,protectedAccount,hash,rev} from "@/lib/d1/migration-codec";
export type RestDocument={name:string;fields?:Record<string,unknown>;createTime?:string;updateTime?:string};
export function parseTimestamp(value:unknown):Timestamp{
 if(typeof value!=="string")throw Error("invalid_timestamp");
 const m=value.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/);
 if(!m)throw Error("invalid_timestamp");
 const seconds=Date.parse(m[1]+"Z")/1000;
 return new Timestamp(seconds,Number((m[2]??"").padEnd(9,"0")));
}
function object(v:unknown):Record<string,unknown>{
 if(!v||typeof v!=="object"||Array.isArray(v))throw Error("invalid_rest_value");
 return v as Record<string,unknown>;
}
export function decodeFields(fields:unknown,reference:(name:string)=>unknown):Record<string,unknown>{
 return Object.fromEntries(Object.entries(object(fields)).map(([k,v])=>[k,decodeRestValue(v,reference)]));
}
export function decodeRestValue(raw:unknown,reference:(name:string)=>unknown):unknown{
 const v=object(raw),keys=Object.keys(v);
 if(keys.length!==1)throw Error("ambiguous_rest_value");
 const x=v[keys[0]];
 switch(keys[0]){
  case "nullValue":if(x!==null&&x!=="NULL_VALUE")throw Error("invalid_null");return null;
  case "booleanValue":if(typeof x!=="boolean")throw Error("invalid_boolean");return x;
  case "stringValue":if(typeof x!=="string")throw Error("invalid_string");return x;
  case "integerValue":{const n=Number(x);if((typeof x!=="number"&&typeof x!=="string")||!Number.isSafeInteger(n))throw Error("unsafe_source_integer");return n;}
  case "doubleValue":{if(typeof x==="number")return x;if(typeof x==="string"&&["NaN","Infinity","-Infinity"].includes(x))return Number(x);throw Error("invalid_double");}
  case "timestampValue":return parseTimestamp(x);
  case "bytesValue":if(typeof x!=="string")throw Error("invalid_bytes");return Buffer.from(x,"base64");
  case "referenceValue":if(typeof x!=="string")throw Error("invalid_reference");return reference(x);
  case "geoPointValue":{const g=object(x);return new GeoPoint(Number(g.latitude??0),Number(g.longitude??0));}
  case "arrayValue":{const a=object(x).values??[];if(!Array.isArray(a))throw Error("invalid_array");return a.map(y=>decodeRestValue(y,reference));}
  case "mapValue":return decodeFields(object(x).fields??{},reference);
  default:throw Error("unsupported_rest_value");
 }
}
export function sourceEvidence(doc:RestDocument,collectionPath:string,base:string,reference:(name:string)=>unknown){
 const prefix=base+"/"+collectionPath+"/";
 if(typeof doc.name!=="string"||!doc.name.startsWith(prefix))throw Error("unexpected_source_path");
 const id=doc.name.slice(prefix.length);
 if(!id||id.includes("/"))throw Error("unexpected_source_id");
 if(!doc.createTime&&!doc.updateTime&&!doc.fields)return {id,revision:null,created:null,hash:null};
 const revision=rev(parseTimestamp(doc.updateTime)),created=rev(parseTimestamp(doc.createTime));
 const data=decodeFields(doc.fields??{},reference);
 const payload=JSON.stringify(encode(collectionPath==="accounts"?protectedAccount(collectionPath+"/"+id,data,revision):data));
 return {id,revision,created,hash:hash(payload)};
}
