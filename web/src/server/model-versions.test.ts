// npm test: the staff page of Blimp's model versions, its half that needs no database (server/model-versions.ts,
// lib/model-versions.ts): which versions and scores /review/model shows, and how scores read. platform/src/ai.test.ts
// reads a real model database through the same code, after npm run ai's own code wrote it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareVersions, FAULT_COLUMNS, faultRows, pct, scoreLine, titleOf, type Scores } from "../lib/model-versions.ts";
import { overviews, RECENT, type Happened, type Scored, type Version } from "./model-versions.ts";

const at = (day: number) => new Date(Date.UTC(2026, 11, day));
const BY = "ana@blimp.test";

/** A version of a model: 0 is the capture rules, the rest trained on snapshot s1. */
function version(name: string, v: string, status: Version["status"]): Version {
  const rules = v === "0";
  return {
    id: `${name}-${v}`, name, version: v, kind: rules ? "rules" : "model", status,
    base_model: rules ? null : "Qwen/Qwen3.5-4B@abc123", artifact: rules ? null : `s3://blimp-ai-eu/blimp/jobs/${name}-${v}/output/model.tar.gz`, dataset: rules ? null : "s1",
    card: null, notes: null, made_by: BY, created_at: at(1), updated_at: at(1),
  };
}
const scores = (right: number): Scores => ({
  items: 10, answered: 10, right, agreement: right / 10, problems: { support: 5, predicted: 4, found: 3, precision: 0.75, recall: 0.6, f1: 6 / 9 }, issues: {},
});
const scored = (v: Version, dataset: string, day: number, right: number): Scored => ({ model_id: v.id, dataset, scores: scores(right), made_by: BY, created_at: at(day), updated_at: at(day) });
const happened = (v: Version, event: string, day: number): Happened => ({ model_id: v.id, version: v.version, event, made_by: BY, note: null, at: at(day) });

test("each model's versions come newest first, with the live one, and its scores on the newest snapshot unless another is asked for", () => {
  const v0 = version("blimp", "0", "live");
  const v10 = version("blimp", "1.0", "retired");
  const v19 = version("blimp", "1.9", "rejected");
  const v110 = version("blimp", "1.10", "candidate");
  const rows = {
    versions: [v19, v0, v110, v10],
    // s1 was scored on first (day 2), s2 later (day 5): s2 is the newer snapshot, whenever its versions were scored again.
    scored: [scored(v0, "s1", 2, 6), scored(v10, "s1", 3, 7), scored(v0, "s2", 5, 5), scored(v110, "s2", 6, 8)],
    happened: [happened(v110, "registered", 6), happened(v19, "rejected", 4)],
  };
  const [blimp, ...more] = overviews(rows);
  assert.equal(more.length, 0);
  assert.deepEqual(blimp.versions.map((v) => v.version), ["1.10", "1.9", "1.0", "0"], "1.10 comes after 1.9");
  assert.equal(blimp.live?.version, "0");
  assert.deepEqual(blimp.snapshots.map((s) => [s.dataset, s.at.getUTCDate(), s.versions]), [["s2", 5, 2], ["s1", 2, 2]]);
  assert.equal(blimp.snapshot, "s2");
  assert.deepEqual(blimp.scored.map((s) => [s.version.version, s.scores.right, s.at.getUTCDate()]), [["1.10", 8, 6], ["0", 5, 5]]);
  assert.deepEqual(blimp.unscored.map((v) => v.version), ["1.9", "1.0"]);
  assert.deepEqual(blimp.recent.map((h) => [h.version, h.event]), [["1.10", "registered"], ["1.9", "rejected"]], "as they came, the newest first");

  const [older] = overviews(rows, "s1");
  assert.deepEqual([older.snapshot, older.scored.map((s) => [s.version.version, s.scores.right]), older.unscored.map((v) => v.version)], ["s1", [["1.0", 7], ["0", 6]], ["1.10", "1.9"]]);
  assert.equal(overviews(rows, "s9")[0].snapshot, "s2", "a snapshot the model does not have shows the newest");
});

test("before any scores nothing is scored; models come in the order of their names; what happened is cut to the newest", () => {
  const blimp0 = version("blimp", "0", "live");
  const zeta = version("zeta", "2.0", "candidate");
  const many = Array.from({ length: RECENT + 5 }, (_, i) => happened(blimp0, "benchmarked", 30 - i));
  const [blimp, other] = overviews({ versions: [zeta, blimp0], scored: [], happened: [happened(zeta, "registered", 31), ...many] });
  assert.deepEqual([blimp.name, other.name], ["blimp", "zeta"]);
  assert.deepEqual([blimp.snapshots, blimp.snapshot, blimp.scored, blimp.unscored], [[], null, [], []]);
  assert.equal(blimp.recent.length, RECENT);
  assert.equal(blimp.recent[0].at.getUTCDate(), 30);
  assert.deepEqual([other.live, other.recent.map((h) => h.event)], [null, ["registered"]]);
});

test("scores read on the page as npm run ai prints them", () => {
  const s: Scores = {
    ...scores(6),
    // jsonb gives keys back shortest first: the page puts the faults in the order of their names.
    issues: {
      overlay: { support: 2, predicted: 1, found: 1, precision: 1, recall: 0.5, f1: 2 / 3 },
      blank: { support: 1, predicted: 0, found: 0, precision: null, recall: 0, f1: 0 },
    },
  };
  assert.deepEqual(faultRows(s), [
    ["any problem", "5", "4", "3", "60.0%", "75.0%", "66.7%"],
    ["blank", "1", "0", "0", "0.0%", "n/a", "0.0%"],
    ["overlay", "2", "1", "1", "50.0%", "100.0%", "66.7%"],
  ]);
  assert.ok(faultRows(s).every((row) => row.length === FAULT_COLUMNS.length));
  assert.equal(scoreLine(s), "agrees with people on 60.0% of 10 items; finds 60.0% of the problems, and 75.0% of what it calls a problem is one");
  assert.deepEqual([pct(null), pct(undefined), pct(1 / 3)], ["n/a", "n/a", "33.3%"]);
  assert.equal(titleOf({ name: "blimp", version: "1.0" }), "Blimp 1.0");
  assert.ok(compareVersions("1.10", "1.9") > 0 && compareVersions("2", "1.9.9") > 0 && compareVersions("1.0", "1") === 0);
});
