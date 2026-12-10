import assert from "node:assert/strict";
import { firstMatchingDocument, isFirestoreResourceExhausted, type PageQuery } from "../src/lib/services/scheduler-query";

type Doc = { id: string; createdAt: string; eligible: boolean; duplicate: boolean };
function fixture(docs: Doc[], failurePage?: number, error: unknown = { code: 8 }) {
  const stats = { requests: 0, returned: 0, cursors: [] as string[] };
  function query(offset = 0, size = 20): PageQuery<Doc> {
    return {
      limit: (n) => query(offset, n),
      startAfter: (cursor) => {
        const index = docs.indexOf(cursor);
        assert.ok(index >= 0, "use actual document snapshot, not just timestamp");
        stats.cursors.push(cursor.id);
        return query(index + 1, size);
      },
      get: async () => {
        stats.requests++;
        if (stats.requests === failurePage) throw error;
        const page = docs.slice(offset, offset + size);
        stats.returned += page.length;
        return { docs: page };
      },
    };
  }
  return { query: query(), stats };
}
function docs(count: number): Doc[] {
  return Array.from({ length: count }, (_, i) => ({
    id: String(i + 1), createdAt: "2026-12-10T00:00:00Z", eligible: false, duplicate: false,
  }));
}
async function main() {
  // Duplicate is beyond the historical 30-document fallback.
  const late = docs(55); late[30].duplicate = true;
  const d = fixture(late);
  assert.equal((await firstMatchingDocument(d.query, row => row.duplicate))?.id, "31");
  assert.equal(d.stats.returned, 40);
  assert.deepEqual(d.stats.cursors, ["20"]);

  // Twenty older ineligible drafts must not hide the 21st eligible draft.
  const drafts = docs(43); drafts[20].eligible = true; drafts[22].eligible = true;
  const a = fixture(drafts);
  assert.equal((await firstMatchingDocument(a.query, row => row.eligible))?.id, "21");
  assert.deepEqual(a.stats.cursors, ["20"]);

  // Stop on first match rather than loading the full queue.
  const early = docs(100); early[0].eligible = true;
  const e = fixture(early);
  assert.equal((await firstMatchingDocument(e.query, row => row.eligible))?.id, "1");
  assert.equal(e.stats.returned, 20); assert.equal(e.stats.requests, 1);

  // Exhaustion, including exact page multiples, is distinct from failure.
  for (const n of [0, 19, 20, 40, 43]) {
    const f = fixture(docs(n));
    assert.equal(await firstMatchingDocument(f.query, row => row.eligible), null);
    assert.equal(f.stats.returned, n);
    assert.equal(f.stats.requests, Math.floor(n / 20) + 1);
  }

  // Neither quota exhaustion nor a missing index may turn into an apparent
  // no-match; do not issue another query after the failed request.
  for (const error of [{ code: 8 }, { code: 9 }, { code: "resource-exhausted" }]) {
    for (const failurePage of [1, 2]) {
      const f = fixture(docs(60), failurePage, error);
      await assert.rejects(firstMatchingDocument(f.query, () => false), actual => actual === error);
      assert.equal(f.stats.requests, failurePage);
    }
  }
  assert.equal(isFirestoreResourceExhausted({ code: 8 }), true);
  assert.equal(isFirestoreResourceExhausted({ code: "resource-exhausted" }), true);
  assert.equal(isFirestoreResourceExhausted({ code: "RESOURCE_EXHAUSTED" }), true);
  assert.equal(isFirestoreResourceExhausted({ code: 9 }), false);
  assert.equal(isFirestoreResourceExhausted(new Error("generic quota message")), false);
  assert.equal(isFirestoreResourceExhausted(null), false);
  await assert.rejects(firstMatchingDocument(fixture(docs(1)).query, () => true, 0), RangeError);
  console.log("Scheduler query regressions passed: late duplicate, late eligible draft, early stop, 5 exhaustion cases, 6 error cases, quota classification, invalid size.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
