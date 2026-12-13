import assert from "node:assert/strict";
import { audienceContext, writerHint } from "../src/lib/audience-context";

const repair = audienceContext("threads_uwaki_neko_xx", 2);
assert.equal(repair.consumerModelRefs[0]?.id, "relationship-repair-consumer");
assert.equal(repair.authorizesPromotion, false);
assert.equal(audienceContext("threads_uwaki_neko_xx", 3).status, "version_mismatch");
assert.equal(audienceContext("__proto__", 1).consumerModelRefs.length, 0);
assert.equal(audienceContext("threads_elk.2086006", 3).consumerModelRefs[0]?.id, "japan-context-consumer");
assert.equal(audienceContext("threads_jellyfish.1619959", 10).purchaseCondition, "対象外");

const activeVersions: Record<string,number> = {
  "threads_uwaki_neko_xx": 2,
  "threads_minami__renai": 7,
  "threads_chinsukedt": 2,
  "threads_otonano_reset": 2,
  "threads_plansetting": 4,
  "threads_date_blueprints": 5,
  "threads_silentstep2026": 5,
  "threads_elk.2086006": 3,
  "threads_jellyfish.1619959": 10,
  "threads_velvetrain8": 2
};
for (const [id, version] of Object.entries(activeVersions)) {
  const hint = writerHint(id, version);
  assert.ok(hint && hint.length <= 80, id);
  assert.match(hint, /着眼例:/);
  assert.doesNotMatch(hint, /対象外|consumer_model_get|購入|販促|https?:/);
  assert.equal(writerHint(id, version + 1), null);
}
assert.equal(writerHint("unknown", 1), null);
assert.equal(writerHint("x_dekio_g", 1), null);
assert.equal(writerHint("__proto__", 1), null);
assert.match(writerHint("threads_plansetting", 4)!, /帰宅時刻/);
