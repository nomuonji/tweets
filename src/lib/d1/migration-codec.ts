import { createHash, createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";
import { Timestamp, GeoPoint, DocumentReference } from "firebase-admin/firestore";
const tag="__tweets_d1_type";
export const hash=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
export function rev(t:FirebaseFirestore.Timestamp|undefined){
  if(!t)throw Error("source_timestamp_missing");
  return new Date(t.seconds*1000).toISOString().slice(0,19)+"."+String(t.nanoseconds).padStart(9,"0")+"Z";
}
export function encode(value:unknown):unknown{
  if(value===null||typeof value==="string"||typeof value==="boolean")return value;
  if(typeof value==="number")return Number.isFinite(value)?value:{[tag]:"number",value:String(value)};
  if(typeof value==="bigint")return {[tag]:"bigint",value:value.toString()};
  if(value instanceof Timestamp)return {[tag]:"timestamp",seconds:value.seconds,nanoseconds:value.nanoseconds};
  if(value instanceof GeoPoint)return {[tag]:"geopoint",latitude:value.latitude,longitude:value.longitude};
  if(value instanceof DocumentReference)return {[tag]:"reference",path:value.path};
  if(value instanceof Date)return {[tag]:"date",value:value.toISOString()};
  if(Buffer.isBuffer(value)||value instanceof Uint8Array)return {[tag]:"bytes",value:Buffer.from(value).toString("base64")};
  if(Array.isArray(value))return value.map(encode);
  if(value&&typeof value==="object"){
    if(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)throw Error("unsupported_source_value");
    const v=value as Record<string,unknown>;
    if(Object.hasOwn(v,tag))return {[tag]:"map",entries:Object.keys(v).sort().map(k=>[k,encode(v[k])])};
    return Object.fromEntries(Object.keys(v).sort().map(k=>[k,encode(v[k])]));
  }
  throw Error("unsupported_source_value");
}
// Encrypt credential-bearing account fields using the existing scheduler key
// inside the authorized runner. Deterministic salt/nonce are derived from the
// full exact plaintext + path + source revision, so identical reruns are stable.
// The key is separated from publication envelopes and nonce never repeats for
// different plaintext under the same key.
export function protectedAccount(path:string,data:Record<string,unknown>,revision:string){
  const {token_meta,credentials,...rest}=data;
  if(token_meta===undefined&&credentials===undefined)return data;
  const secret=process.env.FIREBASE_SERVICE_ACCOUNT;
  if(!secret)throw Error("migration_encryption_key_missing");
  const plain=JSON.stringify(encode({...(token_meta===undefined?{}:{token_meta}),...(credentials===undefined?{}:{credentials})}));
  const scope="tweets-d1-document-account-v1";
  const digest=createHash("sha256").update(path+"\0"+revision+"\0"+plain).digest();
  const key=Buffer.from(hkdfSync("sha256",Buffer.from(secret),digest,scope,32));
  const iv=createHash("sha256").update(scope).update(digest).digest().subarray(0,12);
  const cipher=createCipheriv("aes-256-gcm",key,iv);
  cipher.setAAD(Buffer.from(path+"\0"+revision));
  const body=Buffer.concat([cipher.update(plain,"utf8"),cipher.final()]);
  const auth=cipher.getAuthTag();
  // Verify lossless encryption before admission; no raw token leaves this runner.
  const decipher=createDecipheriv("aes-256-gcm",key,iv);decipher.setAAD(Buffer.from(path+"\0"+revision));decipher.setAuthTag(auth);
  if(Buffer.concat([decipher.update(body),decipher.final()]).toString("utf8")!==plain)throw Error("envelope_verification_failed");
  return {...rest,__d1_account_credentials:{version:1,salt:digest.toString("base64url"),iv:iv.toString("base64url"),tag:auth.toString("base64url"),ciphertext:body.toString("base64url")}};
}
