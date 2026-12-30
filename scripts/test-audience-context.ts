import assert from "node:assert/strict";
import { audienceContext, writerHint } from "../src/lib/audience-context";

const repair = audienceContext("threads_uwaki_neko_xx", 2);
assert.equal(repair.consumerModelRefs[0]?.id, "relationship-repair-consumer");
assert.equal(repair.authorizesPromotion, false);
assert.equal(audienceContext("threads_uwaki_neko_xx", 3).status, "version_mismatch");
assert.equal(audienceContext("__proto__", 1).consumerModelRefs.length, 0);
assert.equal(audienceContext("threads_elk.2086006", 4).consumerModelRefs[0]?.id, "japan-context-consumer");
assert.equal(audienceContext("threads_elk.2086006", 3).status, "version_mismatch");
assert.equal(audienceContext("threads_minami__renai", 7).status, "version_mismatch");
assert.equal(writerHint("threads_elk.2086006", 3), null);
assert.equal(writerHint("threads_minami__renai", 7), null);
assert.equal(audienceContext("threads_jellyfish.1619959", 10).purchaseCondition, "対象外");

const activeVersions: Record<string,number> = {
  "threads_uwaki_neko_xx": 2,
  "threads_minami__renai": 8,
  "threads_chinsukedt": 2,
  "threads_otonano_reset": 2,
  "threads_plansetting": 4,
  "threads_date_blueprints": 5,
  "threads_silentstep2026": 5,
  "threads_elk.2086006": 4,
  "threads_jellyfish.1619959": 10,
  "threads_velvetrain8": 2
};
const withoutFixedExamples = new Set(["threads_uwaki_neko_xx", "threads_minami__renai", "threads_chinsukedt", "threads_date_blueprints"]);
for (const [id, version] of Object.entries(activeVersions)) {
  const hint = writerHint(id, version);
  if (withoutFixedExamples.has(id)) {
    assert.equal(hint, null, id);
    const context = audienceContext(id, version);
    assert.equal(context.status, "hypothesis", id);
    assert.equal("writerAngle" in context, false, id);
  } else {
    assert.ok(hint && hint.length <= 80, id);
    assert.match(hint, /着眼例:/);
    assert.doesNotMatch(hint, /対象外|consumer_model_get|購入|販促|https?:/);
  }
  assert.equal(writerHint(id, version + 1), null);
}
assert.equal(writerHint("unknown", 1), null);
assert.equal(writerHint("x_dekio_g", 1), null);
assert.equal(writerHint("__proto__", 1), null);
assert.doesNotMatch(writerHint("threads_plansetting", 4)!, /帰宅時刻|退勤時刻/);
assert.match(writerHint("threads_plansetting", 4)!, /裁量/);
const reviewed: Record<string, [string,string,number]> = {
  "threads_minami__renai": ["romance-observer-consumer", "0.2", 2],
  "threads_elk.2086006": ["japan-context-consumer", "0.2", 2],
  "threads_plansetting": [
    "work-life-choice-consumer",
    "0.4",
    4
  ],
  "threads_date_blueprints": [
    "marriage-search-consumer",
    "0.2",
    2
  ],
  "threads_chinsukedt": [
    "dating-fatigue-consumer",
    "0.2",
    2
  ],
  "threads_silentstep2026": [
    "english-restart-consumer",
    "0.2",
    2
  ],
  "threads_velvetrain8": [
    "workplace-reading-consumer",
    "0.2",
    2
  ],
  "threads_otonano_reset": [
    "qualification-investment-consumer",
    "0.2",
    2
  ],
  "threads_uwaki_neko_xx": [
    "relationship-repair-consumer",
    "0.1",
    1
  ],
  "threads_jellyfish.1619959": [
    "daishu-consumer",
    "1.8",
    9
  ]
};
for (const [id, expected] of Object.entries(reviewed)) {
  const ctx = audienceContext(id, activeVersions[id]);
  const ref = ctx.consumerModelRefs.find(r => r.role === "primary");
  assert.deepEqual([ref?.id, ref?.version, ref?.revision], expected, id);
  assert.equal(ctx.authorizesPromotion, false);
  assert.equal(ctx.advisoryOnly, true);
}
