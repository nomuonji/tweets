import assert from "node:assert/strict";
import {Timestamp,GeoPoint} from "firebase-admin/firestore";
import {encode,hash,protectedAccount} from "@/lib/d1/migration-codec";
import {sourceEvidence,decodeRestValue} from "@/lib/d1/reconciliation-codec";
const base="projects/example/databases/(default)/documents",t="2026-12-11T00:00:00.123456Z",r="2026-12-11T00:00:00.123456000Z";
const fixture={name:base+"/history/a",createTime:t,updateTime:t,fields:{
 text:{stringValue:"原文"},time:{timestampValue:t},geo:{geoPointValue:{latitude:1,longitude:2}},blob:{bytesValue:"AQI="},
 map:{mapValue:{fields:{z:{integerValue:"2"},a:{arrayValue:{values:[{booleanValue:true},{nullValue:null}]}}}}},
 n:{doubleValue:"NaN"},__tweets_d1_type:{stringValue:"user key"}
}};
const ref=()=>{throw Error("unexpected reference");};
const expected=hash(JSON.stringify(encode({text:"原文",time:new Timestamp(Date.parse("2026-12-11T00:00:00Z")/1000,123456000),geo:new GeoPoint(1,2),blob:Buffer.from([1,2]),map:{z:2,a:[true,null]},n:NaN,__tweets_d1_type:"user key"})));
assert.deepEqual(sourceEvidence(fixture,"history",base,ref),{id:"a",revision:r,created:r,hash:expected});
assert.deepEqual(sourceEvidence({name:base+"/history/orphan"},"history",base,ref),{id:"orphan",revision:null,created:null,hash:null});
assert.throws(()=>sourceEvidence({...fixture,name:base+"/wrong/a"},"history",base,ref));
assert.throws(()=>decodeRestValue({integerValue:"9007199254740993"},ref),/unsafe_source_integer/);
assert.throws(()=>decodeRestValue({unexpectedValue:"x"},ref));
const prev=process.env.FIREBASE_SERVICE_ACCOUNT;
try{
 process.env.FIREBASE_SERVICE_ACCOUNT="synthetic-fixture-key";
 const raw={name:base+"/accounts/a",createTime:t,updateTime:t,fields:{handle:{stringValue:"a"},token_meta:{mapValue:{fields:{access_token:{stringValue:"synthetic-token"}}}}}};
 const expected=hash(JSON.stringify(encode(protectedAccount("accounts/a",{handle:"a",token_meta:{access_token:"synthetic-token"}},r))));
 assert.deepEqual(sourceEvidence(raw,"accounts",base,ref),{id:"a",revision:r,created:r,hash:expected});
 assert(!JSON.stringify(sourceEvidence(raw,"accounts",base,ref)).includes("synthetic-token"));
}finally{if(prev===undefined)delete process.env.FIREBASE_SERVICE_ACCOUNT;else process.env.FIREBASE_SERVICE_ACCOUNT=prev;}
console.log("Reconciliation canonical codec: nanosecond timestamps, typed fields, orphan parents, encrypted account hashes and fail-closed unsupported values passed.");
