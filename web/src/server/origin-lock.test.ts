// npm test (web): the origin lock that turns away requests not sent through CloudFront (server/origin-lock.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { originAllowed } from "./origin-lock.ts";

test("unset, nothing is locked", () => {
  assert.equal(originAllowed("/", null, {}), true);
  assert.equal(originAllowed("/api/blocks", null, { ORIGIN_SECRET: " , " }), true);
});

test("set, only requests carrying the secret pass", () => {
  const env = { ORIGIN_SECRET: "right" };
  assert.equal(originAllowed("/", "right", env), true);
  assert.equal(originAllowed("/", "wrong", env), false);
  assert.equal(originAllowed("/", "", env), false);
  assert.equal(originAllowed("/api/brief", null, env), false);
});

test("the health check passes without it", () => {
  assert.equal(originAllowed("/api/health", null, { ORIGIN_SECRET: "right" }), true);
  assert.equal(originAllowed("/api/health/x", null, { ORIGIN_SECRET: "right" }), false);
});

test("two secrets at once, for changing it without downtime", () => {
  const env = { ORIGIN_SECRET: "old, new" };
  assert.equal(originAllowed("/", "old", env), true);
  assert.equal(originAllowed("/", "new", env), true);
  assert.equal(originAllowed("/", "old, new", env), false);
});
