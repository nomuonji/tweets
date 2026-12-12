// Encrypted migration envelope. The existing scheduler's service-account
// secret is already the trust root for the source DB. Derive a domain-separated
// encryption key locally; never emit that key or OAuth material to logs or Git.
// A rotation of this source secret requires reseeding envelopes before cutover.
import { createCipheriv,createDecipheriv,hkdfSync,randomBytes } from "node:crypto";
import type { AccountDoc } from "@/lib/types";
import {openWithCompatibleKey} from "@/lib/d1/envelope-key-compat";
const context="tweets-d1-publisher-credential-envelope-v1";
function key(salt:Buffer,secret=process.env.FIREBASE_SERVICE_ACCOUNT){
  if(!secret)throw Error("Publisher envelope key unavailable");
  return Buffer.from(hkdfSync("sha256",Buffer.from(secret,"utf8"),salt,context,32));
}
export function sealCredential(accountId:string,value:NonNullable<AccountDoc["token_meta"]>){
  const salt=randomBytes(32),iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",key(salt),iv);
  cipher.setAAD(Buffer.from(context+":"+accountId));
  const payload=Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()]);
  return ["v1",salt.toString("base64url"),iv.toString("base64url"),cipher.getAuthTag().toString("base64url"),payload.toString("base64url")].join(".");
}
export function openCredential(accountId:string,box:string):NonNullable<AccountDoc["token_meta"]>{
  const [v,s,i,t,p,extra]=box.split(".");
  if(v!=="v1"||!s||!i||!t||!p||extra)throw Error("Invalid credential envelope");
  return openWithCompatibleKey(secret=>{
    const decipher=createDecipheriv("aes-256-gcm",key(Buffer.from(s,"base64url"),secret),Buffer.from(i,"base64url"));
    decipher.setAAD(Buffer.from(context+":"+accountId));decipher.setAuthTag(Buffer.from(t,"base64url"));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(p,"base64url")),decipher.final()]).toString("utf8"));
  });
}
