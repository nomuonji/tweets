import assert from "node:assert/strict";
import { buildWriterFeedback } from "../src/lib/writer-feedback";
import type { PostDoc } from "../src/lib/types";

const asOf = "2026-12-27T12:00:00Z";
const post = (id:string, views:number, likes=0): Partial<PostDoc> => ({
  platform_post_id:id, account_id:"a", source_draft_id:"draft-"+id, character_version:2,
  platform:"threads", text:"Test "+id, media_type:"text", has_url:false,
  created_at:"2026-12-22T12:00:00Z",
  performance_snapshots:{"72h":{age_hours:72,captured_at:"2026-12-25T12:00:00Z",
    exposure_metric:"views", capture_source:"threads_insights", metrics:{impressions:views, likes, replies:0,
      reposts_or_rethreads:0, quotes:0, reaction_counters_missing:[]}}},
});
const report = (p:Partial<PostDoc>[]) => buildWriterFeedback(p,"a",2,asOf);
const base=[post("a",0),post("b",10),post("c",30,1),post("d",20)];
const wrongTime=post("late",999);
wrongTime.performance_snapshots!["72h"]!.captured_at="2026-12-25T18:00:00Z";
const wrongMetric=post("wrong",999);
wrongMetric.performance_snapshots!["72h"]!.exposure_metric="impressions";
const excluded=[{...post("old",999),character_version:1},{...post("other",999),account_id:"b"},
  {...post("ad",999),affiliate_product_id:"product"},{...post("url",999),has_url:true},
  {...post("bot",999),source_draft_id:undefined},post("c",999),wrongTime,wrongMetric];
assert.equal(report([...base,...excluded]),undefined);
const unknown=post("missing",900);
delete unknown.performance_snapshots!["72h"]!.metrics.reaction_counters_missing;
const legacy=post("legacy",700);
delete legacy.performance_snapshots!["72h"]!.capture_source;
const partial=post("partial",800);
partial.performance_snapshots!["72h"]!.metrics.reaction_counters_missing=["likes"];
const sample=[...base,...excluded,unknown,partial,post("e",80)];
assert.equal(report(sample)?.withReaction,undefined);
const legacyReport=report([...base,post("e",80),legacy])!;
assert.equal(legacyReport.measured,6);
assert.equal(legacyReport.knownReactionsWithViews,4);
const feedback=report([...sample,post("f",50,2)])!;
assert.equal(feedback.eligible,10);
assert.equal(feedback.measured,8);
assert.equal(feedback.zeroViews,1);
assert.equal(feedback.medianViews,40);
assert.equal(feedback.knownReactionsWithViews,5);
assert.equal(feedback.noReaction,3);
assert.equal(feedback.withReaction?.hook,"Test f");
assert.equal(feedback.withoutReaction?.hook,"Test e");
assert.equal(JSON.stringify(feedback).includes("draft-"),false);
