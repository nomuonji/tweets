import assert from "node:assert/strict";
import { buildSharedReferencePlan, normalizeMyPortalReferencePostIds } from "../src/lib/shared-reference-research";

const id = "2128599851298693549";
assert.deepEqual(normalizeMyPortalReferencePostIds([id, id]), [id]);
for (const invalid of [[Number(id)], ["x_external_" + id], ["../secret"], Array(21).fill(id), null]) {
  assert.throws(() => normalizeMyPortalReferencePostIds(invalid));
}
const plan = buildSharedReferencePlan({
  discoveryKeywords: [" 婚活 ", "婚活", "仕事", ""],
  myPortalReferencePostIds: [id],
});
assert.deepEqual(plan.searchHints, ["婚活", "仕事"]);
assert.deepEqual(plan.pinnedPostIds, [id]);
assert.equal(plan.mode, "agent-read-only");
assert.equal(plan.dataset, "timeline");
assert.match(plan.evidenceBoundary, /not canonical external_posts/);
assert.equal(buildSharedReferencePlan({}).invalidPinnedConfiguration, false);
const malformed = buildSharedReferencePlan({ myPortalReferencePostIds: [123] as unknown as string[] });
assert.equal(malformed.invalidPinnedConfiguration, true);
assert.deepEqual(malformed.pinnedPostIds, []);
console.log("shared reference research tests passed");
