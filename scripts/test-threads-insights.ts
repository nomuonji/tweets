import assert from "node:assert/strict";
import { mapThreadsItemMetrics, parseThreadsPostInsights } from "@/lib/platforms/threads";
import { resolveThreadsOAuthScopes } from "@/lib/oauth/threads-scopes";

const parsed = parseThreadsPostInsights({
  data: [
    { name: "views", period: "lifetime", values: [{ value: 842 }], title: "Views", description: "", id: "views" },
    { name: "likes", period: "lifetime", values: [{ value: 31 }], title: "Likes", description: "", id: "likes" },
    { name: "replies", period: "lifetime", values: [{ value: 4 }], title: "Replies", description: "", id: "replies" },
    { name: "reposts", period: "lifetime", values: [{ value: 2 }], title: "Reposts", description: "", id: "reposts" },
    { name: "quotes", period: "lifetime", values: [{ value: 1 }], title: "Quotes", description: "", id: "quotes" },
  ],
});
assert.deepEqual(parsed, {
  impressions: 842,
  reaction_counters_missing: [],
  likes: 31,
  replies: 4,
  reposts_or_rethreads: 2,
  quotes: 1,
  link_clicks: null,
});

const missingViews = parseThreadsPostInsights({
  data: [
    { name: "likes", period: "lifetime", values: [{ value: 7 }], title: "Likes", description: "", id: "likes" },
  ],
});
assert.equal(missingViews.impressions, null, "unavailable Views must remain null, not zero");
assert.equal(missingViews.likes, 7);

assert.deepEqual(
  resolveThreadsOAuthScopes("threads_basic,threads_keyword_search threads_content_publish"),
  ["threads_basic", "threads_keyword_search", "threads_content_publish", "threads_manage_insights"],
);
assert.deepEqual(resolveThreadsOAuthScopes(""), [
  "threads_basic",
  "threads_content_publish",
  "threads_manage_insights",
]);

console.log("Threads Insights parsing and OAuth scope tests passed.");

const partial = parseThreadsPostInsights({data:[
  {name:"views",period:"lifetime",values:[{value:100}],title:"",description:"",id:"v"},
  {name:"likes",period:"lifetime",values:[{value:0}],title:"",description:"",id:"l"},
  {name:"replies",period:"lifetime",values:[{value:-1}],title:"",description:"",id:"r"},
]});
assert.equal(partial.impressions,100);
assert.equal(partial.likes,0);
assert.deepEqual(partial.reaction_counters_missing,["replies","reposts_or_rethreads","quotes"]);
console.log("Threads partial reaction coverage regression passed.");

// List responses can omit quotes even when the other counters are present.
const listMetrics=mapThreadsItemMetrics({id:"post",timestamp:"2026-12-01T00:00:00Z",like_count:0,reply_count:0,repost_count:0});
assert.deepEqual(listMetrics.reaction_counters_missing,["quotes"]);
const completeListMetrics=mapThreadsItemMetrics({id:"post",timestamp:"2026-12-01T00:00:00Z",like_count:0,reply_count:0,repost_count:0,insights:{data:[{name:"quotes",period:"lifetime",values:[{value:0}],title:"",description:"",id:"q"}]}});
assert.deepEqual(completeListMetrics.reaction_counters_missing,[]);
assert.equal(completeListMetrics.quotes,0);
