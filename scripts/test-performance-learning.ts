import "./test-writer-feedback";
import "./test-owned-content-attribution";
import "./test-generation-work-context";
import "./test-owned-content-clicks";
import assert from "node:assert/strict";
import { isDiscoveryEnabled, isPerformanceLearningEnabled } from "@/lib/account-gates";
import { engagementRate, computePatternAnalysis } from "@/lib/pattern";
import { buildPerformanceSnapshotUpdate, isPerformanceSnapshotDue, performanceSnapshotCandidateBounds, hasValidPerformanceSnapshotTime, hasUsablePerformanceSnapshot, hasCapturedThreadsInsights, metricsForPatternSnapshot, selectPerformanceSnapshotWrites } from "@/lib/performance-snapshots";
import type { PostMetrics } from "@/lib/types";

const activeWithDiscoveryOff = {
  autoPostEnabled: true,
  discoveryEnabled: false,
};
assert.equal(isDiscoveryEnabled(activeWithDiscoveryOff), false);
assert.equal(isPerformanceLearningEnabled(activeWithDiscoveryOff), true);

assert.equal(
  isPerformanceLearningEnabled({
    autoPostEnabled: true,
    discoveryEnabled: false,
    performanceLearningEnabled: false,
  }),
  false,
);
assert.equal(
  isPerformanceLearningEnabled({
    autoPostEnabled: false,
    discoveryEnabled: true,
  }),
  false,
);
assert.equal(
  isPerformanceLearningEnabled({ autoPostEnabled: true }),
  true,
);

const metrics: PostMetrics = {
  impressions: 120,
  likes: 8,
  replies: 2,
  reposts_or_rethreads: 1,
  quotes: 0,
  link_clicks: null,
};
assert.equal(engagementRate(metrics), 0.125);
assert.equal(
  engagementRate({
    impressions: null,
    likes: 8,
    replies: 2,
    reposts_or_rethreads: 1,
  }),
  null,
);
assert.equal(
  engagementRate({
    impressions: 0,
    likes: 8,
    replies: 2,
    reposts_or_rethreads: 1,
  }),
  null,
);

const now = new Date("2026-11-09T12:00:00.000Z");
const createdAtForAge = (ageHours: number) =>
  new Date(now.getTime() - ageHours * 60 * 60 * 1000).toISOString();

const at24 = buildPerformanceSnapshotUpdate(
  createdAtForAge(24),
  metrics,
  "views",
  now,
);
assert.equal(at24["24h"]?.age_hours, 24);
assert.equal(at24["24h"]?.exposure_metric, "views");
assert.equal(at24["24h"]?.metrics.impressions, 120);
assert.equal(at24["72h"], undefined);

assert.ok(buildPerformanceSnapshotUpdate(createdAtForAge(29.99), metrics, "views", now)["24h"]);
assert.equal(
  buildPerformanceSnapshotUpdate(createdAtForAge(30), metrics, "views", now)["24h"],
  undefined,
);
assert.ok(buildPerformanceSnapshotUpdate(createdAtForAge(72), metrics, "views", now)["72h"]);
assert.ok(buildPerformanceSnapshotUpdate(createdAtForAge(77.99), metrics, "views", now)["72h"]);
assert.equal(
  buildPerformanceSnapshotUpdate(createdAtForAge(78), metrics, "views", now)["72h"],
  undefined,
);
assert.deepEqual(
  buildPerformanceSnapshotUpdate("not-a-date", metrics, "views", now),
  {},
);

// Reproduce the missed legacy JST timestamp and exact lower-age boundary.
// The original six-hour UTC string filter misses an equivalent +09:00 time.
const clock = new Date("2026-12-12T12:00:00.000Z");
const oldFrom = "2026-12-11T06:00:00.000Z";
const oldUntil = "2026-12-11T12:00:00.000Z";
const jst = "2026-12-11T19:00:00+09:00";
assert.equal(jst >= oldFrom && jst < oldUntil, false);
const bounds = performanceSnapshotCandidateBounds(clock, "24h");
const withinCandidateRange = (s: string) => s >= bounds.from && s < bounds.until;
for (const s of [
  "2026-12-11T10:00:00Z",
  jst,
  "2026-12-12T00:00:00+14:00",
  "2026-12-10T20:00:00-14:00",
  "2026-12-11T12:00:00Z",
  "2026-12-12T02:00:00+14:00",
]) {
  assert.equal(withinCandidateRange(s), true, s);
  assert.equal(isPerformanceSnapshotDue(s, clock, "24h"), true, s);
}
for (const s of ["2026-12-11T15:00:00+09:00", "2026-12-11T12:00:01Z", "2026-12-12T12:00:00Z", "invalid"]) {
  assert.equal(isPerformanceSnapshotDue(s, clock, "24h"), false, s);
}
assert.equal(isPerformanceSnapshotDue("2026-12-09T21:00:00+09:00", clock, "72h"), true);
const justInTime = "2026-12-11T06:00:01Z";
assert.ok(buildPerformanceSnapshotUpdate(justInTime, metrics, "views", clock)["24h"]);
assert.equal(buildPerformanceSnapshotUpdate(justInTime, metrics, "views", new Date(clock.getTime()+2000))["24h"], undefined);

// All fixed-age analysis paths share the actual observation-time check.
for (const window of ["24h", "72h"] as const) {
  const start = window === "24h" ? 24 : 72;
  const created = createdAtForAge(start);
  const exact = buildPerformanceSnapshotUpdate(created, metrics, "views", now)[window]!;
  assert.equal(hasValidPerformanceSnapshotTime(created, exact, window), true);
  assert.equal(hasValidPerformanceSnapshotTime(created, undefined, window), false);
  assert.equal(hasValidPerformanceSnapshotTime(created, {...exact, captured_at: "invalid"}, window), false);
  assert.equal(hasValidPerformanceSnapshotTime(created, {...exact, captured_at: new Date(now.getTime()-1).toISOString()}, window), false);
  assert.equal(hasValidPerformanceSnapshotTime(created, {...exact, captured_at: new Date(now.getTime()+6*3_600_000).toISOString()}, window), false);
  assert.equal(hasValidPerformanceSnapshotTime(created, {...exact, age_hours: start+6, captured_at: new Date(now.getTime()+6*3_600_000-1).toISOString()}, window), true);
}

const makePost = (
  text: string,
  impressions: number | null,
  likes: number,
) => ({
  text,
  metrics: {
    impressions,
    likes,
    replies: 0,
    reposts_or_rethreads: 0,
  },
});
const reachFirstAnalysis = computePatternAnalysis(
  [
    makePost("春の朝は静かだ。", 100, 1),
    makePost("夕方の空気が好きだ。", 110, 1),
    makePost("雨の日は本を読みたくなる。", 90, 1),
    makePost("これってどう思う？", 10, 5),
    makePost("みんなはどうしてる？", 20, 5),
    makePost("これは普通なのかな？", 30, 5),
    makePost("表示数がない投稿", null, 100),
  ],
  "test-account",
  "72h",
  "views",
);
assert.equal(reachFirstAnalysis.analyzedPosts, 6);
assert.equal(reachFirstAnalysis.measurementWindow, "72h");
assert.equal(reachFirstAnalysis.exposureMetric, "views");
assert.equal(reachFirstAnalysis.patterns[0].structure, "一つの観察を短く言い切る");
assert.equal(reachFirstAnalysis.patterns[0].medianImpressions, 100);
assert.equal(reachFirstAnalysis.patterns[1].structure, "問いかけで始める");
assert.equal(reachFirstAnalysis.patterns[1].medianImpressions, 20);
// Compare only within the same account and fixed-age exposure cohort:
// [10, 20, 30, 90, 100, 110] => account median 60.
assert.equal(reachFirstAnalysis.accountMedianImpressions, 60);
assert.ok(Math.abs((reachFirstAnalysis.patterns[0].medianExposureLift ?? 0) - 100 / 60) < 1e-10);
assert.ok(Math.abs((reachFirstAnalysis.patterns[1].medianExposureLift ?? 0) - 20 / 60) < 1e-10);
assert.equal(reachFirstAnalysis.patterns[0].outliersAtLeast3x, 0);

// A one-off 12x breakout is a candidate to inspect, NOT proof that its
// text structure caused the breakout. Zero/missing exposures cannot distort the baseline.
const withBreakout = computePatternAnalysis(
  [
    makePost("晴れた朝に出かけた。", 10, 1),
    makePost("昨日の風は冷たかった。", 20, 1),
    makePost("窓の外を見ていた。", 30, 1),
    makePost("猫が隣に座った。", 300, 4),
    makePost("測れていない投稿", 0, 10),
    makePost("指標が欠落した投稿", null, 10),
  ],
  "another-account",
  "24h",
  "impressions",
);
assert.equal(withBreakout.analyzedPosts, 4);
assert.equal(withBreakout.accountMedianImpressions, 25);
assert.equal(withBreakout.patterns[0].maxExposureLift, 12);
assert.equal(withBreakout.patterns[0].medianExposureLift, 1);
assert.equal(withBreakout.patterns[0].outliersAtLeast3x, 1);

console.log("Performance-learning tests passed.");


// Exercise the actual analysis entrypoints in a separate mocked runtime.
// Shared D1 quota failures must escape the per-account catch and fail the run;
// unrelated account failures must not stop the next account.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { D1PublisherError } from "@/lib/services/d1-runtime-client";
import { isDiscoveryD1AdmissionBlocked } from "@/lib/discovery-budget-boundary";
async function verifyAnalysisAdmissionBoundary(script: string, blocked: boolean) {
  const source = readFileSync(script, "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText;
  const attempts: string[] = [];
  const errors: string[] = [];
  const accounts = ["a", "b", "c"].map(id => ({
    id, handle: id, platform: "threads", connected: true, autoPostEnabled: true,
  }));
  const quota = new D1PublisherError(429, "data_read_budget_exhausted");
  let resolveDone!: () => void;
  const done = new Promise<void>(resolve => { resolveDone = resolve; });
  let exitCode = 0;
  const vmProcess = { argv: [], exit(code: number) { exitCode = code; resolveDone(); } };
  const chain = {
    where(_field: string, _op: string, value: string) {
      if (accounts.some(a => a.id === value)) attempts.push(value);
      return chain;
    },
    limit() { return chain; },
    async get() { throw blocked ? quota : new Error("individual failure"); },
  };
  const datetime = { minus() { return datetime; }, toISO() { return "2026-12-01T00:00:00Z"; } };
  const deps: Record<string, unknown> = {
    "firebase-admin/firestore": {},
    "luxon": { DateTime: { utc: () => datetime } },
    "@/lib/character-version": { getCharacterVersion: () => 1, belongsToCharacterVersion: () => true },
    "@/lib/account-gates": { isPerformanceLearningEnabled: () => true, isDiscoveryEnabled: () => false },
    "@/lib/firebase/admin": { adminDb: { collection: () => chain } },
    "@/lib/pattern": {},
    "@/lib/performance-cohorts": {},
    "@/lib/performance-snapshots": {},
    "@/lib/services/firestore.server": { getAccounts: async () => accounts },
    "@/lib/services/insight-service": {},
    "@/lib/discovery-budget-boundary": { isDiscoveryD1AdmissionBlocked },
  };
  runInNewContext(compiled, {
    exports: {}, require(name: string) {
      assert.ok(name in deps, "unexpected import: " + name);
      return deps[name];
    },
    process: vmProcess,
    console: {
      log(message: string) { if (message.includes("Updated ")) resolveDone(); },
      error(message: string) { errors.push(message); },
      warn() {},
    },
  });
  await done;
  assert.deepEqual(attempts, blocked ? ["a"] : ["a", "b", "c"], script);
  assert.equal(exitCode, blocked ? 1 : 0, script);
  assert.equal(errors.length, blocked ? 1 : 3, script);
}
async function verifyAnalysisAdmissionBoundaries() {
  for (const script of ["scripts/analyze-patterns.ts", "scripts/analyze-legacy-cohorts.ts"]) {
    await verifyAnalysisAdmissionBoundary(script, true);
    await verifyAnalysisAdmissionBoundary(script, false);
  }
  console.log("Analysis shared-budget stop regression passed.");
}
void verifyAnalysisAdmissionBoundaries().catch(error => {
  console.error(error);
  process.exitCode = 1;
});


// A pre-existing but invalid checkpoint must not suppress a real in-window
// acquisition. Measured zero is valid and must not trigger repeated API calls.
for(const window of ["24h","72h"] as const){
  const age=window==="24h"?24:72;
  const created=createdAtForAge(age);
  const valid=buildPerformanceSnapshotUpdate(created,metrics,"views",now)[window]!;
  for(const impressions of [0,120]){
    assert.equal(hasUsablePerformanceSnapshot(created,{...valid,metrics:{...valid.metrics,impressions}},window),true);
  }
  for(const impressions of [null,-1,NaN,Infinity]){
    assert.equal(hasUsablePerformanceSnapshot(created,{...valid,metrics:{...valid.metrics,impressions}},window),false);
  }
  assert.equal(hasUsablePerformanceSnapshot(created,undefined,window),false);
  assert.equal(hasUsablePerformanceSnapshot(created,{...valid,captured_at:"invalid"},window),false);
  assert.equal(hasUsablePerformanceSnapshot(created,{...valid,captured_at:new Date(now.getTime()+6*3600000).toISOString()},window),false);
  assert.equal(isPerformanceSnapshotDue(created,new Date(now.getTime()+6*3600000),window),false);
}
console.log("Invalid fixed-age checkpoint recovery eligibility passed.");

import {observedReactions,bindTacticalObservations} from "@/lib/tactical-study";
const partialMetrics:PostMetrics={...metrics,impressions:100,likes:0,replies:0,reposts_or_rethreads:0,reaction_counters_missing:["replies"]};
const partialSnapshot=buildPerformanceSnapshotUpdate(createdAtForAge(72),partialMetrics,"views",now)["72h"]!;
assert.deepEqual(partialSnapshot.metrics.reaction_counters_missing,["replies"]);
assert.equal(observedReactions(partialSnapshot.metrics),null);
assert.equal(engagementRate(partialSnapshot.metrics),null);
assert.equal(observedReactions({...partialSnapshot.metrics,reaction_counters_missing:[]}),0);
const partialRows=bindTacticalObservations([{id:"partial",account_id:"a",character_version:1,text:"観察",created_at:createdAtForAge(72),performance_snapshots:{"72h":partialSnapshot}}],"a",1,[{post_id:"partial",arm:"control"}]);
assert.equal(partialRows[0].impressions,100);
assert.equal(partialRows[0].reactions,null);
const partialPattern=computePatternAnalysis([{text:"観察",metrics:partialSnapshot.metrics}],"a");
assert.equal(partialPattern.analyzedPosts,1);
assert.equal(partialPattern.patterns[0].medianImpressions,100);
assert.equal(partialPattern.patterns[0].medianEngagementRate,null);
assert.equal(partialPattern.patterns[0].totalReplies,null);
assert.equal(partialPattern.patterns[0].totalLikes,0);
const mixedPattern=computePatternAnalysis([{text:"観察",metrics:partialSnapshot.metrics},{text:"観察",metrics:{...metrics,impressions:100,reaction_counters_missing:[]}}],"a");
assert.equal(mixedPattern.patterns[0].count,2);
assert.equal(mixedPattern.patterns[0].avgEngagementRate,engagementRate({...metrics,impressions:100}));
console.log("Partial reaction coverage survives snapshot and tactical/pattern aggregation.");


// First usable checkpoint wins across sync and dedicated capture. An invalid
// old record is replaced as one whole field, not merged counter by counter.
const first=buildPerformanceSnapshotUpdate(createdAtForAge(72),{...metrics,impressions:0},"views",now)["72h"]!;
const second=buildPerformanceSnapshotUpdate(createdAtForAge(72),{...metrics,impressions:120},"views",new Date(now.getTime()+3600000))["72h"]!;
assert.deepEqual(selectPerformanceSnapshotWrites(createdAtForAge(72),{"72h":first},{"72h":second}),{});
assert.deepEqual(selectPerformanceSnapshotWrites(createdAtForAge(72),{"72h":{...first,captured_at:"invalid"}},{"72h":second}),{"performance_snapshots.72h":second});
assert.deepEqual(selectPerformanceSnapshotWrites(createdAtForAge(72),undefined,{"72h":{...second,metrics:{...second.metrics,impressions:null}}}),{});
assert.deepEqual(selectPerformanceSnapshotWrites(createdAtForAge(72),undefined,{"72h":second}),{"performance_snapshots.72h":second});
// A list sync may win the race with direct Insights. Legacy `missing: []`
 // is not evidence of complete coverage. The direct capture replaces the
 // entire checkpoint once, in either write order, while still in the window.
for (const window of ["24h","72h"] as const) {
  const age=window==="24h"?24:72;
  const created=createdAtForAge(age);
  const list=buildPerformanceSnapshotUpdate(created,{...metrics,reaction_counters_missing:[]},"views",now)[window]!;
  const direct=buildPerformanceSnapshotUpdate(created,{...metrics,reaction_counters_missing:[]},"views",new Date(now.getTime()+1000),"threads_insights")[window]!;
  assert.equal(hasCapturedThreadsInsights(created,list,window),false);
  assert.equal(hasCapturedThreadsInsights(created,direct,window),true);
  assert.deepEqual(selectPerformanceSnapshotWrites(created,{[window]:list},{[window]:direct}),{["performance_snapshots."+window]:direct});
  assert.deepEqual(selectPerformanceSnapshotWrites(created,{[window]:direct},{[window]:list}),{});
  assert.deepEqual(selectPerformanceSnapshotWrites(created,{[window]:direct},{[window]:direct}),{});
  assert.equal(hasCapturedThreadsInsights(created,{...direct,captured_at:new Date(now.getTime()+6*3600000).toISOString()},window),false);
}
console.log("First valid fixed-age checkpoint preservation passed.");

// Pattern learning must not treat legacy placeholder zeros as observed
// reactions. Exposure still contributes to the same fixed-age cohort.
{
  const created = createdAtForAge(72);
  const zero: PostMetrics = {
    impressions: 100, likes: 0, replies: 0, reposts_or_rethreads: 0,
    quotes: 0, reaction_counters_missing: [],
  };
  const list = buildPerformanceSnapshotUpdate(created, zero, "views", now)["72h"]!;
  const direct = buildPerformanceSnapshotUpdate(created, zero, "views", now, "threads_insights")["72h"]!;
  const legacyWithoutMetadata = { ...list, metrics: { ...zero, reaction_counters_missing: undefined } };
  const directWithoutMetadata = { ...direct, metrics: { ...zero, reaction_counters_missing: undefined } };
  const partial = { ...direct, metrics: { ...zero, reaction_counters_missing: ["replies" as const] } };
  const inputs = [list, legacyWithoutMetadata, directWithoutMetadata, direct, partial];
  const posts = inputs.map((snapshot, index) => ({
    text: "観察 " + index,
    metrics: metricsForPatternSnapshot(created, snapshot, "72h", "threads"),
  }));
  const analysis = computePatternAnalysis(posts, "test", "72h", "views");
  assert.equal(analysis.analyzedPosts, 5);
  assert.equal(analysis.accountMedianImpressions, 100);
  assert.equal(analysis.accountMedianEngagementRate, 0);
  assert.equal(analysis.patterns[0].totalLikes, null);
  assert.equal(analysis.patterns[0].totalReplies, null);
  assert.equal(computePatternAnalysis(posts.slice(0, 3), "test", "72h", "views").accountMedianEngagementRate, null);
  assert.equal(computePatternAnalysis([posts[3]], "test", "72h", "views").accountMedianEngagementRate, 0);
  assert.equal(computePatternAnalysis([posts[4]], "test", "72h", "views").accountMedianEngagementRate, null);
  assert.deepEqual(metricsForPatternSnapshot(created, list, "72h", "x"), list.metrics);
}
console.log("Fixed-age pattern reaction coverage regression passed.");
