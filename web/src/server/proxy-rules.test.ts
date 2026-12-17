// npm test (web): what the proxy turns away before a page runs (server/proxy-rules.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SESSION_COOKIE, turnedAway } from "./proxy-rules.ts";

const LOCKED = { ORIGIN_SECRET: "right" };
const ask = (pathname: string, more: { origin?: string | null; hasSession?: boolean } = {}) => ({ pathname, origin: null, hasSession: false, ...more });

test("a staff page is not found without a session, and left to its own check with one", () => {
  assert.equal(turnedAway(ask("/review/lessons"), {}), "not-found");
  assert.equal(turnedAway(ask("/review/lessons", { hasSession: true }), {}), null);
  assert.equal(turnedAway(ask("/review"), {}), null);
  assert.equal(turnedAway(ask("/"), {}), null);
});

test("the origin lock covers every path, and comes before the staff page rule", () => {
  for (const path of ["/", "/api/blocks", "/review/lessons"]) {
    assert.equal(turnedAway(ask(path, { hasSession: true }), LOCKED), "forbidden", path);
  }
  assert.equal(turnedAway(ask("/review/lessons"), LOCKED), "forbidden");
  assert.equal(turnedAway(ask("/review/lessons", { origin: "right" }), LOCKED), "not-found");
  assert.equal(turnedAway(ask("/api/health"), LOCKED), null);
});

test("the proxy has no matcher: one would take the origin lock off every other path", async () => {
  const proxy = await readFile(new URL("../proxy.ts", import.meta.url), "utf8");
  assert.doesNotMatch(proxy, /export const config\b/);
});

test("the cookie the proxy looks for is the one sign-in sets", async () => {
  const accounts = await readFile(new URL("./accounts.ts", import.meta.url), "utf8");
  assert.match(accounts, new RegExp(`SESSION_COOKIE = "${SESSION_COOKIE}"`));
});
