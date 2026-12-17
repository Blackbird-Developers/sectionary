import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureRoot } from "./capture-root.js";

const base = mkdtempSync(join(tmpdir(), "capture-root-"));
const data = join(base, "data");
const page = join(data, "myzoobox.com", "home");
const run = join(data, "rr-2026-11-18", "run-3");
mkdirSync(page, { recursive: true });
mkdirSync(join(run, "nike.com", "home"), { recursive: true });
writeFileSync(join(page, "manifest.json"), "{}");

test("keys start with the store whichever folder is given", () => {
  assert.equal(captureRoot(data, true), data);
  assert.equal(captureRoot(join(data, "myzoobox.com"), true), data);
  assert.equal(captureRoot(page, true), data);
  assert.equal(captureRoot(join(page, "manifest.json"), false), data);
});

test("run folders stay the root, as before", () => {
  assert.equal(captureRoot(run, true), run);
  assert.equal(captureRoot(join(run, "nike.com"), true), run);
});
