// npm test (platform): the migration ledger says which files a database has run, and what may still be renumbered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { compareLedger, KNOWN_SHARED, problems } from "./migration-ledger.ts";

test("a database that ran every file has nothing left and no problem", () => {
  const files = ["0001_a.sql", "0002_b.sql", "0003_c.sql"];
  const ledger = compareLedger(files, files);
  assert.deepEqual(ledger, { applied: files, unapplied: [], unknown: [], late: [], shared: [], gaps: [] });
  assert.deepEqual(problems(ledger), []);
});

test("new files after the last one run are simply waiting", () => {
  const ledger = compareLedger(["0001_a.sql", "0002_b.sql", "0003_c.sql"], ["0001_a.sql"]);
  assert.deepEqual(ledger.unapplied, ["0002_b.sql", "0003_c.sql"]);
  assert.deepEqual(problems(ledger), []);
});

test("a file not run that sorts before one already run is reported: it would run out of order", () => {
  // A branch cut before 0003 merged brings its own 0002.
  const ledger = compareLedger(["0001_a.sql", "0002_old_branch.sql", "0003_c.sql"], ["0001_a.sql", "0003_c.sql"]);
  assert.deepEqual(ledger.late, ["0002_old_branch.sql"]);
  assert.match(problems(ledger)[0], /0002_old_branch\.sql .* out of order/);
});

test("a name the database ran with no file is reported, and still counts for its number", () => {
  // Store removal's 0047 ran in production from its branch; main then took 0047 for another file.
  const ledger = compareLedger(["0046_a.sql", "0047_retake_later.sql"], ["0046_a.sql", "0047_retake_later.sql", "0047_store_blocks.sql"]);
  assert.deepEqual(ledger.unknown, ["0047_store_blocks.sql"]);
  assert.deepEqual(ledger.shared, [{ number: "0047", files: ["0047_retake_later.sql", "0047_store_blocks.sql"] }]);
  assert.equal(problems(ledger).length, 1, "the missing file is the problem; the pair itself both ran, so neither is renamed");
});

test("a pair that both ran is history, not a problem", () => {
  const files = ["0047_retake_later.sql", "0047_store_blocks.sql"];
  const ledger = compareLedger(files, files);
  assert.equal(ledger.shared.length, 1);
  assert.deepEqual(problems(ledger), []);
});

test("two files not yet run with one number are a collision between branches", () => {
  const ledger = compareLedger(["0053_a.sql", "0054_watch.sql", "0054_other.sql"], ["0053_a.sql"]);
  assert.match(problems(ledger).join("\n"), /0054 is taken by 2 files: 0054_other\.sql, 0054_watch\.sql\. Renumber 0054_other\.sql, 0054_watch\.sql/);
});

test("numbers nobody has are listed, so a branch can take one without guessing", () => {
  assert.deepEqual(compareLedger(["0053_a.sql", "0056_review_day.sql"], ["0053_a.sql"]).gaps, ["0054", "0055"]);
});

test("the files in this checkout share no number except the old pairs", async () => {
  const files = (await readdir(resolve(import.meta.dirname, "../drizzle"))).filter((f) => f.endsWith(".sql"));
  const ledger = compareLedger(files, files);
  assert.deepEqual(ledger.shared.map((s) => s.number).filter((n) => !KNOWN_SHARED.has(n)), [],
    "two migrations have one number: renumber the one that has run in no database (npm run db:ledger says which)");
});
