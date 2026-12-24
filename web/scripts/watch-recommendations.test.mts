import assert from "node:assert/strict";
import { test } from "node:test";
import { selectRecommendation, type EditorialExample, type RecommendationInput } from "../src/lib/watch-recommendations.ts";
import { bloomBox, changed, pawplan, quiet, scenarios } from "./watch-recommendations.fixtures.mts";

const preview = (input: RecommendationInput, examples: readonly EditorialExample[] = [pawplan, bloomBox]) =>
  selectRecommendation(input, examples, { allowFictional: true });
const finding = changed.store.findings[0];
const withFinding = (overrides: Partial<typeof finding>) => ({
  ...changed, store: { ...changed.store, findings: [{ ...finding, ...overrides }] },
});
const replay = { ...changed, previousExampleId: pawplan.id };

test("the reviewed question leads to one dated example and a separate test", () => {
  const { fact, recommendation, reason } = preview(changed);
  assert.equal(reason, null);
  assert.equal(fact?.after, "Pick your roast");
  assert.equal(fact?.beforeAt, finding.beforeAt);
  assert.equal(recommendation?.id, pawplan.id);
  assert.deepEqual(recommendation?.source, pawplan.source);
  assert.equal(recommendation?.connection, changed.topic!.connection + " " + pawplan.connection);
  assert.equal(recommendation?.limit, pawplan.limit);
  assert.deepEqual(recommendation?.experiment, pawplan.experiment);
});

test("changing the store, topic and library changes the result", () => {
  const input = {
    ...changed, category: "Books",
    store: { ...changed.store, brand: "Book House", findings: [{ ...finding, fact: "Book House changed the offer.", before: "Monthly", after: "Pause anytime" }] },
    topic: { ...changed.topic!, decision: bloomBox.decision, connection: "Book House promises flexibility." },
  };
  const example = {
    ...bloomBox, targetCategory: "Books", appliesTo: "changed" as const,
    connection: "Bloom Box also answers a question about timing.",
  };
  const result = preview(input, [pawplan, example]);
  assert.equal(result.recommendation?.source.brand, example.source.brand);
  assert.equal(result.fact?.after, "Pause anytime");
  assert.doesNotMatch(JSON.stringify(result), /Pawplan|Beanpost|coffee/i);
});

test("fictional records are disabled by default, including on replay", () => {
  assert.equal(selectRecommendation(replay, [pawplan]).recommendation, null);
  assert.equal(selectRecommendation(replay, [{ ...pawplan, fictional: false }]).recommendation?.id, pawplan.id);
  const unmarked = { ...pawplan, fictional: undefined } as unknown as EditorialExample;
  assert.equal(preview(changed, [unmarked]).recommendation, null);
});

test("a button alone cannot establish relevance, but the fact survives", () => {
  for (const topic of [null, { ...changed.topic!, decision: " " }, { ...changed.topic!, findingId: "other" }]) {
    const result = preview({ ...changed, topic });
    assert.equal(result.fact?.fact, finding.fact);
    assert.equal(result.recommendation, null);
    assert.ok(result.reason);
  }
});

test("quiet weeks allow only a separate dated library idea without a competitor claim", () => {
  const result = preview({ ...quiet, previousExampleId: pawplan.id });
  assert.equal(result.fact, null);
  assert.equal(result.recommendation?.id, bloomBox.id);
  assert.doesNotMatch(JSON.stringify(result), /Beanpost|Pawplan|Pick your roast/);
  assert.equal(preview(quiet, [{ ...bloomBox, appliesTo: "changed" }]).recommendation, null);
  assert.equal(preview({ ...quiet, store: { ...quiet.store, lastChecked: null } }).recommendation, null);
});

test("lost and withdrawn findings never become a quiet-week idea", () => {
  for (const input of [
    scenarios.withdrawn.input,
    { ...replay, store: { ...changed.store, findings: [] } },
    { ...quiet, check: { ...quiet.check, withdrawn: 1 } },
    { ...quiet, check: { ...quiet.check, outcome: "changed" as const } },
    { ...quiet, store: { ...quiet.store, findings: [finding] } },
  ]) {
    const result = preview(input);
    assert.equal(result.fact, null);
    assert.equal(result.recommendation, null);
    assert.ok(result.reason);
  }
});

test("even an interpretation-only correction invalidates the old topic until reviewed again", () => {
  const corrected = { ...withFinding({ revision: "correction-1" }), previousExampleId: pawplan.id };
  const result = preview(corrected);
  assert.equal(result.fact?.fact, finding.fact);
  assert.equal(result.recommendation, null);
  const topic = { ...changed.topic!, revision: "correction-1", decision: bloomBox.decision, connection: "The question has changed." };
  const newMatch = { ...bloomBox, appliesTo: "changed" as const };
  const updated = preview({ ...corrected, topic }, [pawplan, newMatch]);
  assert.equal(updated.recommendation?.id, newMatch.id);
  assert.doesNotMatch(JSON.stringify(updated), /Pawplan|names the choice/);
});

test("a removed source leaves the verified fact and a reason to pass", () => {
  const { examples } = scenarios.withoutExample;
  for (const records of [[], examples, [{ ...pawplan, status: "withdrawn" as const }]]) {
    const result = preview(replay, records);
    assert.equal(result.fact?.fact, finding.fact);
    assert.equal(result.recommendation, null);
    assert.ok(result.reason);
    assert.doesNotMatch(JSON.stringify(result), /Pawplan|Coffee matched/);
  }
});

test("blocked stores return only the agreed wording, whether allowed or display state changes first", () => {
  for (const input of [
    { ...replay, check: { ...changed.check, allowed: false } },
    { ...replay, store: { ...changed.store, state: "unavailable" as const } },
  ]) assert.deepEqual(preview(input), { fact: null, recommendation: null, reason: "This store is currently unavailable." });
});

test("missed, unreviewed, baseline and incomparable weeks suppress both fact and advice", () => {
  for (const state of ["baseline", "missed", "pending", "waiting", "unsure", "paused"] as const) {
    const result = preview({ ...replay, store: { ...changed.store, state } });
    assert.equal(result.fact, null);
    assert.equal(result.recommendation, null);
  }
  for (const check of [
    ...(["queued", "running", "in-review", "missed", "rejected", null] as const).map(state => ({ ...changed.check, state })),
    ...(["not-comparable", "unchanged", "baseline", null] as const).map(outcome => ({ ...changed.check, outcome })),
  ]) {
    const result = preview({ ...replay, check });
    assert.equal(result.fact, null);
    assert.equal(result.recommendation, null);
  }
});

test("only valid, ordered checks for this issue and focus may produce a fact", () => {
  for (const input of [
    { ...changed, week: "2026-12-06" }, { ...changed, week: "2026-02-30" },
    { ...changed, week: "2026-11-30" }, { ...changed, asOf: "2026-12-08T08:59:59Z" },
    { ...changed, asOf: "bogus" }, { ...changed, store: { ...changed.store, findings: [finding, finding] } },
    withFinding({ beforeAt: null }), withFinding({ beforeAt: finding.afterAt }),
    withFinding({ afterAt: "2026-12-09T00:00:00Z" }), withFinding({ before: null, after: null }),
    withFinding({ before: { privateNote: "hidden" } as unknown as string }),
  ]) {
    assert.equal(preview(input).fact, null);
    assert.equal(preview(input).recommendation, null);
  }
  assert.ok(preview(withFinding({ before: null })).fact);
  assert.ok(preview(withFinding({ after: null })).fact);
});

test("ineligible records cannot be selected, even by a saved ID", () => {
  const source = pawplan.source;
  const experiment = pawplan.experiment;
  const cases: Record<string, Partial<EditorialExample>> = {
    category: { source: { ...source, category: " coffee " } }, competitor: { source: { ...source, brand: "beanpost" } },
    target: { targetCategory: "Books" }, goal: { goal: "lower-churn" }, topic: { decision: "Is delivery free?" },
    mode: { appliesTo: "quiet" }, draft: { status: "draft" }, blocked: { sourceStatus: "blocked" },
    singleReviewer: { secondReviewed: false }, noEvidence: { source: { ...source, evidence: " " } },
    rawImage: { source: { ...source, evidence: "https://example.invalid/image.png" } },
    noDate: { source: { ...source, observedAt: "" } }, invalid: { source: { ...source, observedAt: "2026-02-30T00:00:00Z" } },
    future: { source: { ...source, observedAt: "2026-12-18T00:00:00Z" }, approvedAt: "2026-12-19T00:00:00Z" },
    earlyApproval: { approvedAt: "2026-12-08T09:15:59Z" }, cutoff: { approvedAt: "2026-12-14T00:00:00Z" },
    expiresNow: { expiresAt: changed.asOf }, badExpiry: { expiresAt: "never" }, missingLimit: { limit: "" },
    noChange: { experiment: { ...experiment, change: "" } }, noControl: { experiment: { ...experiment, holdFixed: [] } },
    noRisk: { experiment: { ...experiment, downside: "" } }, noSkip: { experiment: { ...experiment, skip: "" } },
    noMetric: { experiment: { ...experiment, metric: "" } },
  };
  for (const [name, overrides] of Object.entries(cases)) {
    const result = preview(replay, [{ ...pawplan, ...overrides }]);
    assert.equal(result.recommendation, null, name);
    assert.ok(result.fact, name);
    assert.ok(result.reason, name);
  }
});

test("approval before the cutoff and current validity are both required on later reads", () => {
  const e = { ...pawplan, approvedAt: "2026-12-13T23:59:59.999Z", expiresAt: "2026-12-20T00:00:00Z" };
  assert.ok(preview(replay, [e]).recommendation);
  for (const asOf of ["2026-12-09T10:00:00Z", "2026-12-20T00:00:00Z"]) {
    assert.equal(preview({ ...replay, asOf }, [e]).recommendation, null);
  }
  assert.equal(preview({ ...replay, asOf: quiet.asOf }, [{ ...e, approvedAt: changed.asOf, expiresAt: null }]).recommendation, null);
});

test("an issue written after its week ended may have what was approved before it was written, and nothing approved later", () => {
  const e = { ...pawplan, approvedAt: "2026-12-16T09:00:00Z" };
  const read = (publishedAt?: string | null, asOf = "2026-12-20T10:00:00Z") => preview({ ...changed, asOf, publishedAt }, [e]).recommendation?.id;
  assert.equal(read("2026-12-16T09:00:01Z"), e.id);
  for (const early of [undefined, null, "bogus", "2026-12-14T00:05:00Z", "2026-12-16T09:00:00Z"]) assert.equal(read(early), undefined);
  assert.equal(read("2026-12-16T09:00:01Z", "2026-12-16T08:00:00Z"), undefined, "not before it was approved");
  // Written early, or read again later: the end of the week still counts for what was approved in time.
  assert.equal(preview({ ...changed, publishedAt: "2026-12-10T10:00:00Z" }).recommendation?.id, pawplan.id);
});

test("replay prefers a valid saved choice, then newest evidence, then ID independent of order", () => {
  const b = { ...pawplan, id: "b", source: { ...pawplan.source, observedAt: "2026-12-09T08:00:00Z" } };
  const a = { ...b, id: "a" };
  for (const examples of [[a, pawplan, b], [b, a, pawplan], [pawplan, b, a]]) {
    const snapshot = structuredClone(examples);
    assert.equal(preview(changed, examples).recommendation?.id, a.id);
    assert.equal(preview(replay, examples).recommendation?.id, pawplan.id);
    assert.equal(preview({ ...changed, previousExampleId: b.id }, examples).recommendation?.id, b.id);
    assert.deepEqual(examples, snapshot);
  }
  assert.equal(preview(replay, [{ ...pawplan, status: "withdrawn" }, b]).recommendation?.id, b.id);
  assert.equal(preview(replay, [pawplan, { ...pawplan, sourceStatus: "blocked" }]).recommendation, null);
});

test("projection excludes account, reviewer, storage and raw capture fields at every depth", () => {
  const extras = { note: "PRIVATE", account: "PRIVATE", answers: { save: "PRIVATE" }, url: "https://example.invalid/raw" };
  const input = { ...changed, ...extras, store: { ...changed.store, ...extras, findings: [{ ...finding, ...extras }] } };
  const row = { ...pawplan, ...extras, source: { ...pawplan.source, ...extras }, experiment: { ...pawplan.experiment, ...extras } };
  const result = preview(input, [row]);
  assert.deepEqual(result, preview(changed));
  assert.notEqual(result.recommendation?.experiment.holdFixed, row.experiment.holdFixed);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|raw|button-edit|original|approvedAt|secondReviewed/);
});
