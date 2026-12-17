import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acceptanceReport } from "./acceptance-report.mts";

const report = (env: Record<string, string | undefined> = {}) => {
  const lines: string[] = [];
  const errors: unknown[] = [];
  return { lines, errors, ...acceptanceReport("review", { log: (line) => lines.push(line), logError: (error) => errors.push(error), env }) };
};

test("a green run prints each part and counts its checks", () => {
  const r = report();
  r.check("before any part", true);
  r.startPart("1. schema");
  r.check("one", true);
  r.startPart("2. only staff");
  r.check("two", true, "a detail is printed only when the check fails");
  assert.equal(r.finish(), 0);
  assert.deepEqual(r.lines, ["PASS  before any part", "\n=== 1. schema", "PASS  one", "\n=== 2. only staff", "PASS  two", "\nAll review checks passed (3 checks in 2 parts)"]);
});

test("the end of the log names every failed check under its part, and the part an error stopped the run in", () => {
  const r = report();
  r.check("fixtures imported", false);
  r.startPart("1. schema");
  r.check("one", false, "expected 2");
  r.check("two", true);
  r.startPart("18. marked parts");
  r.check("three", false, { got: 1 });
  r.startPart("19. sites");
  r.crashed(new Error("Command failed: npm run import\nFAILED page/manifest.json: write CONNECTION_CLOSED"));
  assert.equal(r.finish(), 1);
  assert.equal(r.errors.length, 1, "the error itself is printed, with its stack");
  assert.ok(r.lines.includes("FAIL  one  (expected 2)") && r.lines.includes('FAIL  three  ({"got":1})'));
  assert.equal(r.lines.at(-1), [
    "",
    "3 check(s) failed, in 3 part(s):",
    "  setup",
    "    FAIL  fixtures imported",
    "  1. schema",
    "    FAIL  one",
    "  18. marked parts",
    "    FAIL  three",
    "An error stopped the checks in part 19. sites, and the checks after it did not run: Command failed: npm run import / FAILED page/manifest.json: write CONNECTION_CLOSED",
  ].join("\n"));
  assert.ok(!r.lines.some((line) => line.startsWith("::")), "no GitHub commands outside GitHub Actions");
});

test("on GitHub Actions each failure is an annotation titled with its part, and the step summary lists the failures", () => {
  const dir = mkdtempSync(join(tmpdir(), "acceptance-report-"));
  try {
    const summary = join(dir, "summary.md");
    const r = report({ GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary });
    r.startPart("20. a whole site: hide, bring back");
    r.check("50% of the blocks | hidden", false, "line one\nline two");
    r.check(String.raw`a \| in a name`, false);
    assert.equal(r.finish(), 1);
    assert.ok(r.lines.includes("::error title=review acceptance%2C part 20. a whole site%3A hide%2C bring back::50%25 of the blocks | hidden  (line one%0Aline two)"), r.lines.join("\n"));
    // In the table both "\" and "|" are escaped, so the second name shows as written.
    assert.equal(readFileSync(summary, "utf8"), [
      "### review acceptance: 2 check(s) failed",
      "",
      "| Part | Failed check |",
      "|---|---|",
      String.raw`| 20. a whole site: hide, bring back | 50% of the blocks \| hidden |`,
      String.raw`| 20. a whole site: hide, bring back | a \\\| in a name |`,
      "",
      "",
    ].join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
