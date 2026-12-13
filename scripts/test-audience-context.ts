import assert from "node:assert/strict";
import { audienceContext } from "../src/lib/audience-context";

const repair = audienceContext("threads_uwaki_neko_xx", 2);
assert.equal(repair.consumerModelRefs[0]?.id, "relationship-repair-consumer");
assert.equal(repair.authorizesPromotion, false);
assert.equal(audienceContext("threads_uwaki_neko_xx", 3).status, "version_mismatch");
assert.equal(audienceContext("__proto__", 1).consumerModelRefs.length, 0);
assert.equal(audienceContext("threads_elk.2086006", 3).consumerModelRefs[0]?.id, "japan-context-consumer");
assert.equal(audienceContext("threads_jellyfish.1619959", 10).purchaseCondition, "対象外");
