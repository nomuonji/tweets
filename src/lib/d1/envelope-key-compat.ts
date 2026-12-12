// Compatibility for the two documented service-account encodings (JSON and
// base64 JSON). Only equivalent representations of the configured credential
// are tried; AES-GCM authentication must succeed. Never log candidate material.
export function envelopeKeyCandidates(raw=process.env.FIREBASE_SERVICE_ACCOUNT):string[]{
 if(!raw)throw Error("D1 envelope key unavailable");
 const values=new Set([raw,raw.trim()]);
 const trimmed=raw.trim();
 try{
  const decoded=trimmed.startsWith("{")?trimmed:Buffer.from(trimmed,"base64").toString("utf8");
  const obj=JSON.parse(decoded);
  if(!obj||typeof obj!=="object"||typeof obj.private_key!=="string"||typeof obj.client_email!=="string")return Array.from(values);
  for(const json of [decoded,decoded.trim(),JSON.stringify(obj),JSON.stringify(obj,null,2),JSON.stringify(obj,null,4)]){
   for(const value of [json,json.trim(),json.trim()+"\n"]){
    values.add(value);values.add(Buffer.from(value,"utf8").toString("base64"));
   }
  }
 }catch{/* Non-JSON fixture or legacy raw key: exact representation only. */}
 return Array.from(values);
}
export function openWithCompatibleKey<T>(open:(secret:string)=>T):T{
 for(const candidate of envelopeKeyCandidates()){
  try{return open(candidate);}catch{/* no fallback data; require authenticated decryption */}
 }
 throw Error("D1 credential envelope authentication failed");
}
