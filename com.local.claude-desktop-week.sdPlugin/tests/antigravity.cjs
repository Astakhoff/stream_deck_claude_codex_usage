const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseQuota } = require("../bin/antigravity");
const now = Date.parse("2026-12-07T00:00Z");
const resetTime = "2026-12-14T00:00:00Z";
const model = (label, quotaInfo) => ({ label, quotaInfo });

test("quota and reset belong to the same most constrained available model", () => {
  const data = parseQuota({ clientModelConfigs: [
    model("unavailable", {}), model("expired", { remainingFraction: 0, resetTime: "2026-12-01" }),
    model("Pro", { remainingFraction: 0.8, resetTime: "2026-12-09" }),
    model("Flash", { remainingFraction: 0.2, resetTime }),
  ] }, now);
  assert.equal(data.model, "Flash");
  assert.equal(data.remaining, 20);
  assert.equal(Date.parse(data.resetsAt), Date.parse(resetTime));
});
test("protobuf zero is supported and absent quota is unavailable", () => {
  assert.equal(parseQuota({ clientModelConfigs: [model("Pro", { resetTime })] }, now).remaining, 0);
  assert.throws(() => parseQuota({ clientModelConfigs: [model("disabled", {})] }, now), /NO_QUOTA/);
});

test("banked resets use remaining counts even before claimable, and exclude duplicates and expired grants", () => {
  const { parseBankedResets } = require("../bin/antigravity");
  const entry = { resetId: "a", remainingCount: 3, claimable: false, expireTime: resetTime };
  const parse = response => parseBankedResets({ response }, now).resetCredits.grants;
  assert.deepEqual(parse({ bankedResets: [entry, entry, { ...entry, resetId: "b", expireTime: "2026-01-01" }] }),
    [{ count: 3, expiresAt: new Date(resetTime).toISOString() }]);
  assert.deepEqual(parse({ groups: [{}] }), []);
  assert.throws(() => parse({}), /RESET_DATA/);
  assert.throws(() => parse({ groups: [], bankedResets: null }), /RESET_DATA/);
});
