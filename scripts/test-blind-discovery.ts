import assert from "node:assert/strict";
import {
  BLIND_DISCOVERY_SEEDS,
  buildBlindDiscoveryPlan,
  buildBlindObservationId,
  hashBlindSourceText,
  readDistinctReceiptWindow,
} from "@/lib/blind-discovery";

async function main() {
  assert.ok(BLIND_DISCOVERY_SEEDS.length >= 15);
  assert.equal(new Set(BLIND_DISCOVERY_SEEDS.map((seed) => seed.id)).size, BLIND_DISCOVERY_SEEDS.length);
  assert.equal(new Set(BLIND_DISCOVERY_SEEDS.map((seed) => seed.query)).size, BLIND_DISCOVERY_SEEDS.length);

  const first = buildBlindDiscoveryPlan(0, "2026-11-12");
  const firstAgain = buildBlindDiscoveryPlan(0, "2026-11-12");
  const second = buildBlindDiscoveryPlan(first.nextCursorIndex, "2026-11-13");
  assert.deepEqual(first, firstAgain, "A retry on the same cursor/date must resolve to the same source query.");
  assert.deepEqual(first.lanes, ["Top", "Latest"]);
  assert.notEqual(first.seed.id, second.seed.id);
  assert.match(first.queryId, /^blind:v1:/);
  assert.match(first.runId, /^blind_20261112_/);

  const topReceipt = buildBlindObservationId(first.runId, "tweet-1", "Top");
  const latestReceipt = buildBlindObservationId(first.runId, "tweet-1", "Latest");
  const nextDayReceipt = buildBlindObservationId(second.runId, "tweet-1", "Top");
  assert.notEqual(topReceipt, latestReceipt, "The two acquisition lanes require separate immutable receipts.");
  assert.notEqual(topReceipt, nextDayReceipt, "A later search run must append a new observation, not overwrite the old one.");
  assert.equal(topReceipt, buildBlindObservationId(first.runId, "tweet-1", "Top"));
  assert.notEqual(hashBlindSourceText("same source"), hashBlindSourceText("changed source"));

  assert.throws(() => buildBlindDiscoveryPlan(-1, "2026-11-12"));
  assert.throws(() => buildBlindDiscoveryPlan(0, "not-a-date"));

  const dataset = Array.from({length: 600}, (_, i) => ({id: String(i), eligible: i >= 25}));
  // Duplicates must not fill the requested distinct slots.
  dataset[26] = {...dataset[26], id: dataset[25].id};
  const requests: number[] = [];
  const readPage = async (size: number, cursor: number | undefined) => {
    requests.push(size);
    const offset = cursor ?? 0;
    const items = dataset.slice(offset, offset + size);
    return {items, cursor: offset + items.length};
  };
  const one = await readDistinctReceiptWindow(1, readPage, x => x.eligible, x => x.id);
  assert.deepEqual(one.selected.map(x=>x.id), ["25"]);
  assert.equal(one.scannedReceipts, 40);
  assert.deepEqual(requests, [20,20]);
  requests.length = 0;
  const two = await readDistinctReceiptWindow(2, readPage, x=>x.eligible, x=>x.id);
  assert.deepEqual(two.selected.map(x=>x.id), ["25","27"]);
  assert.equal(two.scannedReceipts, 40);
  requests.length = 0;
  const none = await readDistinctReceiptWindow(1, readPage, ()=>false, x=>x.id);
  assert.equal(none.scannedReceipts, 500);
  assert.equal(none.selected.length, 0);
  assert.equal(requests.reduce((a,b)=>a+b,0),500);
  requests.length = 0;
  const firstPage = await readDistinctReceiptWindow(1, readPage, ()=>true, x=>x.id);
  assert.equal(firstPage.scannedReceipts,20);
  assert.equal(requests.length,1);

  console.log(`Blind Discovery planner tests passed (${BLIND_DISCOVERY_SEEDS.length} independent seeds).`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
