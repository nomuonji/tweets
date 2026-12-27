import assert from "node:assert/strict";
import {assertOwnedCampaign,findOwnedContentUrl,makeOwnedCampaignUrl,ownedCampaignStatus} from "../src/lib/owned-content-attribution";
const base="https://bloom.antonbase.com/blog/example?lang=ja#table";
const tracked=makeOwnedCampaignUrl(base,"threads","threads_uwaki_neko_xx","kanna-261212.a01");
const u=new URL(tracked);
assert.equal(u.searchParams.get("lang"),"ja");
assert.equal(u.hash,"#table");
assert.equal(u.searchParams.get("utm_source"),"threads");
assert.equal(u.searchParams.get("utm_medium"),"social");
assert.equal(u.searchParams.get("utm_content"),"kanna-261212.a01");
assert.equal(findOwnedContentUrl("投稿\n"+tracked,base),tracked);
assert.equal(findOwnedContentUrl(base,base),base);
const identity = ["threads","threads_uwaki_neko_xx","kanna-261212","a01"] as const;
assert.equal(ownedCampaignStatus(tracked,base,...identity),"tracked");
assert.doesNotThrow(()=>assertOwnedCampaign(tracked,base,...identity));
// The old destination-only check accepted these, losing or misassigning referrals.
for(const bad of [base,tracked.replace("utm_source=threads","utm_source=x"),tracked.replace("utm_medium=social","utm_medium=email"),
  tracked.replace("owned_threads_uwaki_neko_xx","owned_other"),tracked.replace("kanna-261212.a01","other-261212.a01")]) {
  assert.equal(findOwnedContentUrl(bad,base),bad);
  assert.equal(ownedCampaignStatus(bad,base,...identity),"campaign_mismatch");
  assert.throws(()=>assertOwnedCampaign(bad,base,...identity),/exact reviewed/);
}
assert.equal(ownedCampaignStatus(tracked,base,"threads","threads_uwaki_neko_xx"),"missing_identity");
assert.equal(ownedCampaignStatus(tracked.replace("/example","/wrong"),base,...identity),"destination_mismatch");
assert.equal(ownedCampaignStatus(tracked.replace("#table","&utm_source=x#table"),base,...identity),"destination_mismatch");
assert.throws(()=>assertOwnedCampaign(tracked,base,"threads","other","kanna-261212","a01"),/campaign_mismatch/);
const longRun="r".repeat(80),longCandidate="c".repeat(100);
const longUrl=new URL(makeOwnedCampaignUrl(base,"x","account",longRun));
longUrl.searchParams.set("utm_content",longRun+"."+longCandidate);
assert.equal(ownedCampaignStatus(longUrl.href,base,"x","account",longRun,longCandidate),"tracked");
// Harness candidate IDs are trimmed strings, including non-ASCII and punctuation.
const unicodeUrl=new URL(tracked);
unicodeUrl.searchParams.set("utm_content","kanna-261212.候補 一&二");
assert.equal(ownedCampaignStatus(unicodeUrl.href,base,"threads","threads_uwaki_neko_xx","kanna-261212","候補 一&二"),"tracked");
assert.equal(ownedCampaignStatus(unicodeUrl.href,base,"threads","threads_uwaki_neko_xx","kanna-261212","候補 一&三"),"campaign_mismatch");
assert.equal(ownedCampaignStatus(unicodeUrl.href,base,"threads","threads_uwaki_neko_xx","kanna-261212"," 候補 一&二"),"missing_identity");
assert.equal(ownedCampaignStatus(unicodeUrl.href,base,"threads","threads_uwaki_neko_xx","kanna-261212","c".repeat(101)),"missing_identity");
for(const bad of [tracked.replace("lang=ja","lang=en"),tracked.replace("#table","#other"),tracked.replace("/example","/example-other"),tracked.replace("bloom.antonbase.com","bloom.antonbase.com.evil.test"),tracked.replace("https://","https://user@"),tracked.replace("#table","&utm_source=x#table"),tracked.replace("#table","&redirect=evil#table")]) assert.equal(findOwnedContentUrl(bad,base),null,bad);
assert.equal(findOwnedContentUrl("http://example.com/a","http://example.com/a"),"http://example.com/a");
assert.throws(()=>makeOwnedCampaignUrl("http://example.com/a","threads","acct","candidate"));
assert.throws(()=>makeOwnedCampaignUrl(tracked,"threads","acct","candidate"));
assert.throws(()=>makeOwnedCampaignUrl(base,"threads","acct","candidate with spaces"));
console.log("Owned-content attribution regression checks passed");
