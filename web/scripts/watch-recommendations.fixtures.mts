// All brands, evidence, dates and approvals here are fictional. Never seed these into Watch.
import type { EditorialExample, RecommendationInput } from "../src/lib/watch-recommendations.ts";

const goal = "increase-paid-subscriptions";
const decision = "How do I choose the right subscription for me?";
const finding = {
  id: "button-edit", revision: "original", fact: "Beanpost changed its main button.",
  before: "Choose your coffee", after: "Pick your roast",
  beforeAt: "2026-12-01T09:00:00.000Z", afterAt: "2026-12-08T09:00:00.000Z",
};

export const changed: RecommendationInput = {
  week: "2026-12-07", asOf: "2026-12-14T00:00:00.000Z", goal, category: "Coffee",
  store: {
    brand: "Beanpost", state: "changed", findings: [finding],
    checkedAt: finding.afterAt, lastChecked: finding.beforeAt,
  },
  check: { allowed: true, state: "approved", outcome: "changed", withdrawn: 0 },
  findingId: finding.id,
  topic: { decision, findingId: finding.id, revision: finding.revision, connection: "Beanpost names the choice of roast." },
};

export const pawplan: EditorialExample = {
  id: "pawplan-breed-2026-12-08", fictional: true, decision, goal, targetCategory: "Coffee", appliesTo: "changed",
  status: "approved", secondReviewed: true, approvedAt: "2026-12-09T09:00:00Z", expiresAt: null, sourceStatus: "active",
  source: {
    brand: "Pawplan", category: "Pet food", observedAt: "2026-12-08T09:16:00.000Z",
    headline: "Dinner, sorted by breed",
    evidence: "Made for your dog. Tell us the breed, age and any allergies. We weigh each bag to match.",
  },
  connection: "Pawplan tells shoppers how their dog’s breed affects the plan.",
  limit: "Neither example tells us how many visitors subscribed.",
  experiment: {
    change: "Test “Coffee matched to your taste” against your current headline.",
    holdFixed: ["price", "discount", "button", "subscription steps"],
    metric: "New paid subscriptions per 100 unique visitors in each version.",
    downside: "Shoppers may expect a personal recommendation and leave if they have to choose alone.",
    skip: "Skip this test if you don’t use taste preferences to recommend a coffee.",
  },
};

const flexibility = "What if I need to skip a delivery?";
export const quiet: RecommendationInput = {
  ...changed, week: "2026-12-14", asOf: "2026-12-21T00:00:00Z",
  store: {
    ...changed.store, state: "quiet", findings: [],
    checkedAt: "2026-12-15T09:00:00Z", lastChecked: finding.afterAt,
  },
  check: { ...changed.check, outcome: "unchanged" },
  findingId: null, topic: { decision: flexibility, findingId: null, revision: null, connection: "" },
};

export const bloomBox: EditorialExample = {
  ...pawplan, id: "bloombox-skip-2026-12-10", decision: flexibility, appliesTo: "quiet",
  approvedAt: "2026-12-11T12:30:00Z",
  source: {
    brand: "Bloom Box", category: "Flowers", observedAt: "2026-12-10T10:15:00Z",
    headline: "Away next week?", evidence: "Skip a delivery from your account before we pack your flowers.",
  },
  connection: "Bloom Box explains how subscribers can skip a delivery before they choose a plan. Coffee buyers may have the same question.",
  limit: "The page gives no figures for signups or cancellations.",
  experiment: {
    change: "Test adding “Skip a delivery from your account” beside the delivery schedule.",
    holdFixed: ["price", "delivery options", "button", "subscription steps"],
    metric: pawplan.experiment.metric,
    downside: "Readers may assume they can skip even after an order has shipped.",
    skip: "Skip this test if customers need to contact support to pause a delivery.",
  },
};

const withdrawn: RecommendationInput = {
  ...changed, store: { ...changed.store, state: "quiet", findings: [] },
  check: { ...changed.check, withdrawn: 1 }, findingId: null, topic: quiet.topic,
};
const missed: RecommendationInput = {
  ...quiet, store: { ...quiet.store, state: "missed", checkedAt: null },
  check: { ...quiet.check, state: "missed", outcome: null },
};
const examples = [pawplan, bloomBox];
export const scenarios = {
  changed: { input: changed, examples },
  quiet: { input: quiet, examples },
  withoutExample: { input: changed, examples: [{ ...pawplan, sourceStatus: "removed" as const }, bloomBox] },
  withdrawn: { input: withdrawn, examples },
  missed: { input: missed, examples },
};
