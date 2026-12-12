// Lossless Firestore value codec used only at the application boundary.
import { Timestamp, GeoPoint, FieldValue } from "firebase-admin/firestore";
import {openCredential,sealCredential} from "@/lib/services/d1-credential-box";
import { createCipheriv,createDecipheriv,hkdfSync,randomBytes } from "node:crypto";
export type DocData=Record<string,unknown>;
const tag="__tweets_d1_type";
export function isRecord(v:unknown):v is DocData{
  return Boolean(v&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null));
}
export function encodeValue(v:unknown):unknown{
  if(v===null||typeof v==="string"||typeof v==="boolean")return v;
  if(typeof v==="number")return Number.isFinite(v)?v:{[tag]:"number",value:String(v)};
  if(typeof v==="bigint")return {[tag]:"bigint",value:String(v)};
  if(v instanceof Timestamp)return {[tag]:"timestamp",seconds:v.seconds,nanoseconds:v.nanoseconds};
  if(v instanceof GeoPoint)return {[tag]:"geopoint",latitude:v.latitude,longitude:v.longitude};
  if(v instanceof Date)return {[tag]:"date",value:v.toISOString()};
  if(Buffer.isBuffer(v)||v instanceof Uint8Array)return {[tag]:"bytes",value:Buffer.from(v).toString("base64")};
  if(Array.isArray(v))return v.map(encodeValue);
  if(isRecord(v)){
    const keys=Object.keys(v).sort();
    if(Object.hasOwn(v,tag))return {[tag]:"map",entries:keys.map(k=>[k,encodeValue(v[k])])};
    return Object.fromEntries(keys.map(k=>[k,encodeValue(v[k])]));
  }
  if(v&&typeof v==="object"&&typeof (v as {path?:unknown}).path==="string"&&typeof (v as {get?:unknown}).get==="function")return {[tag]:"reference",path:(v as {path:string}).path};
  throw Error("Unsupported document value");
}
export function decodeValue(v:unknown,reference:(p:string)=>unknown):unknown{
  if(Array.isArray(v))return v.map(x=>decodeValue(x,reference));
  if(!isRecord(v))return v;
  if(Object.hasOwn(v,tag)){
    switch(v[tag]){
      case "number":return Number(v.value);
      case "bigint":return BigInt(String(v.value));
      case "timestamp":return new Timestamp(Number(v.seconds),Number(v.nanoseconds));
      case "geopoint":return new GeoPoint(Number(v.latitude),Number(v.longitude));
      case "date":return new Date(String(v.value));
      case "bytes":return Buffer.from(String(v.value),"base64");
      case "reference":return reference(String(v.path));
      case "map":return Object.fromEntries((v.entries as [string,unknown][]).map(([k,x])=>[k,decodeValue(x,reference)]));
      default:throw Error("Unsupported stored document value");
    }
  }
  return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,decodeValue(x,reference)]));
}
export function decodeDocument(payload:string,path:string,revision:string,reference:(p:string)=>unknown,includeCredentials=true):DocData{
  const value=decodeValue(JSON.parse(payload),reference);
  if(!isRecord(value))throw Error("Invalid document payload");
  const account=path.startsWith("accounts/")&&path.split("/").length===2;
  if(account&&!includeCredentials){
    // A configuration-only caller must never decrypt or return credentials.
    for(const k of ["token_meta","credentials","__d1_account_credentials","__d1_publisher_box","__d1_envelope_revision","__d1_credential_updated_ms","__d1_credential_expires_ms"])delete value[k];
    return value;
  }
  const envelope=value.__d1_account_credentials;
  if(path.startsWith("accounts/")&&path.split("/").length===2&&isRecord(envelope)){
    const secret=process.env.FIREBASE_SERVICE_ACCOUNT;
    if(!secret)throw Error("Document account envelope key missing");
    const salt=Buffer.from(String(envelope.salt),"base64url");
    const key=Buffer.from(hkdfSync("sha256",Buffer.from(secret),salt,"tweets-d1-document-account-v1",32));
    const decipher=createDecipheriv("aes-256-gcm",key,Buffer.from(String(envelope.iv),"base64url"));
    decipher.setAAD(Buffer.from(path+"\0"+String(value.__d1_envelope_revision??revision)));decipher.setAuthTag(Buffer.from(String(envelope.tag),"base64url"));
    const raw=Buffer.concat([decipher.update(Buffer.from(String(envelope.ciphertext),"base64url")),decipher.final()]).toString("utf8");
    const restored=decodeValue(JSON.parse(raw),reference);
    if(!isRecord(restored))throw Error("Invalid credential envelope");
    delete value.__d1_account_credentials;Object.assign(value,restored);
  }
  if(path.startsWith("accounts/")&&path.split("/").length===2){
    const box=value.__d1_publisher_box;
    if(typeof box==="string"&&box)value.token_meta={...(isRecord(value.token_meta)?value.token_meta:{}),...openCredential(path.split("/")[1],box)};
    delete value.__d1_publisher_box;delete value.__d1_envelope_revision;delete value.__d1_credential_updated_ms;delete value.__d1_credential_expires_ms;
  }
  return value;
}
// Account secrets never enter the D1 document payload in plaintext.
export function encodeAccountDocument(data:DocData,path:string,revision:string):unknown{
  const {token_meta,credentials,...rest}=data;
  const secret=process.env.FIREBASE_SERVICE_ACCOUNT;
  if(!secret)throw Error("Document account envelope key missing");
  const salt=randomBytes(32),iv=randomBytes(12);
  const key=Buffer.from(hkdfSync("sha256",Buffer.from(secret),salt,"tweets-d1-document-account-v1",32));
  const cipher=createCipheriv("aes-256-gcm",key,iv);cipher.setAAD(Buffer.from(path+"\0"+revision));
  const plain=JSON.stringify(encodeValue({...(token_meta===undefined?{}:{token_meta}),...(credentials===undefined?{}:{credentials})}));
  const ciphertext=Buffer.concat([cipher.update(plain,"utf8"),cipher.final()]);
  const token=isRecord(token_meta)?token_meta:null;
  const box=rest.platform==="threads"&&token&&typeof token.access_token==="string"&&token.access_token&&typeof token.user_id==="string"&&token.user_id?sealCredential(path.split("/")[1],token as Parameters<typeof sealCredential>[1]):null;
  const time=(v:unknown)=>typeof v==="string"&&Number.isFinite(Date.parse(v))?Date.parse(v):null;
  return encodeValue({...rest,__d1_account_credentials:{version:1,salt:salt.toString("base64url"),iv:iv.toString("base64url"),tag:cipher.getAuthTag().toString("base64url"),ciphertext:ciphertext.toString("base64url")},__d1_publisher_box:box,__d1_credential_updated_ms:time(token?.refreshed_at),__d1_credential_expires_ms:time(token?.expires_at)});
}
export const cloneValue=(v:unknown,ref:(p:string)=>unknown)=>decodeValue(encodeValue(v),ref);
const DELETE=Symbol("field-delete");
const equal=(a:unknown,b:unknown)=>JSON.stringify(encodeValue(a))===JSON.stringify(encodeValue(b));
function transformed(value:unknown,prior:unknown,allowDelete:boolean):unknown|typeof DELETE{
  if(!(value instanceof FieldValue))return value;
  if(value.isEqual(FieldValue.delete())){if(!allowDelete)throw Error("delete sentinel requires merge/update");return DELETE;}
  if(value.isEqual(FieldValue.serverTimestamp()))return Timestamp.now();
  const type=value.constructor.name;
  const raw=value as unknown as {operand?:number;elements?:unknown[]};
  if(type==="NumericIncrementTransform"&&typeof raw.operand==="number")return typeof prior==="number"?prior+raw.operand:raw.operand;
  if(type==="ArrayUnionTransform"&&Array.isArray(raw.elements)){
    const arr=Array.isArray(prior)?prior.slice():[];
    for(const v of raw.elements)if(!arr.some(x=>equal(x,v)))arr.push(v);
    return arr;
  }
  if(type==="ArrayRemoveTransform"&&Array.isArray(raw.elements))return (Array.isArray(prior)?prior:[]).filter(x=>!raw.elements!.some(v=>equal(x,v)));
  throw Error("Unsupported Firestore field transform: "+type);
}
function safeField(k:string){if(!k||["__proto__","prototype","constructor"].includes(k))throw Error("Unsafe field name");return k;}
function mergeMap(target:DocData,input:DocData,merge:boolean):DocData{
  const out:DocData=merge?{...target}:{};
  for(const [name,v] of Object.entries(input)){
    const k=safeField(name);const old=target[k];const resolved=transformed(v,old,merge);
    if(resolved===DELETE){delete out[k];continue;}
    if(isRecord(resolved)){
      const oldMap=isRecord(old)?old:{};
      out[k]=mergeMap(oldMap,resolved,merge&&Object.keys(resolved).length>0);
    }else out[k]=resolved;
  }
  return out;
}
export function setDocument(prior:DocData|null,data:DocData,merge:boolean){return mergeMap(prior??{},data,merge);}
export function getField(doc:unknown,field:string):unknown{
  let value=doc;for(const k of field.split(".")){if(!isRecord(value)||!Object.hasOwn(value,k))return undefined;value=value[k];}return value;
}
export function updateDocument(prior:DocData,changes:DocData){
  const out={...prior};
  for(const [field,v] of Object.entries(changes)){
    const parts=field.split(".").map(safeField);let node=out;
    for(const key of parts.slice(0,-1)){const old=node[key];node[key]=isRecord(old)?{...old}:{};node=node[key] as DocData;}
    const key=parts[parts.length-1];const resolved=transformed(v,node[key],true);
    if(resolved===DELETE)delete node[key];
    else node[key]=isRecord(resolved)?mergeMap({},resolved,false):resolved;
  }
  return out;
}
