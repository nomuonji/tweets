// Firestore is a disconnected historical source. Import only from explicit migration scripts.
import {cert,getApps,initializeApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
export function getLegacySource(){
 const raw=process.env.FIREBASE_SERVICE_ACCOUNT;
 if(!raw)throw Error("Legacy source credential missing");
 const trimmed=raw.trim();
 const info=JSON.parse(trimmed.startsWith("{")?trimmed:Buffer.from(trimmed,"base64").toString("utf8"));
 const app=getApps().find(x=>x.name==="tweets-legacy-source")??initializeApp({credential:cert(info)},"tweets-legacy-source");
 return {db:getFirestore(app),credential:app.options.credential!};
}
