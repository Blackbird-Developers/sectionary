// npm test (web): which section of the account page a visit opens (lib/account-tabs.ts), no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accountTabFor, accountTabHref, isAccountTab } from "../lib/account-tabs.ts";

test("a named tab wins", () => {
  assert.equal(accountTabFor({ tab: "security" }), "security");
  assert.equal(accountTabFor({ tab: "api-keys", billing: "error" }), "api-keys");
});

test("an unknown or repeated tab falls back", () => {
  assert.equal(accountTabFor({ tab: "nope" }), "profile");
  assert.equal(accountTabFor({ tab: ["plan", "security"] }), "profile");
  assert.equal(accountTabFor({}), "profile");
});

test("other parameters open the tab they belong to", () => {
  assert.equal(accountTabFor({ two_step: "setup" }), "security");
  assert.equal(accountTabFor({ two_step: "unavailable" }), "security");
  assert.equal(accountTabFor({ billing: "none" }), "plan");
  assert.equal(accountTabFor({ checkout: "done" }), "plan");
});

test("addresses", () => {
  assert.equal(accountTabHref("profile"), "/account");
  assert.equal(accountTabHref("emails"), "/account?tab=emails");
  assert.ok(isAccountTab("plan"));
  assert.ok(!isAccountTab("Plan"));
});
