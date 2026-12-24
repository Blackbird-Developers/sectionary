// Pure selection for one focus in a private issue. The server supplies the current,
// authorised WatchIssueStore and check, never a saved copy of the old advice.
type Finding = {
  id: string;
  revision: string; // server-only revision key, changed by every correction
  fact: string;
  before: string | null;
  after: string | null;
  beforeAt: string | null;
  afterAt: string;
};

export type RecommendationInput = {
  week: string; // Monday, YYYY-MM-DD
  asOf: string; // UTC time of this read
  publishedAt?: string | null; // UTC time this issue was written, which may be after its week ended
  goal: "increase-paid-subscriptions";
  category: string; // merchant category, from the same taxonomy as the library
  store: {
    brand: string;
    state: "baseline" | "changed" | "quiet" | "pending" | "waiting" | "missed" | "unsure" | "paused" | "unavailable";
    checkedAt: string | null;
    lastChecked: string | null;
    findings: readonly Finding[]; // only the currently approved findings
  };
  check: {
    allowed: boolean;
    state: "queued" | "running" | "in-review" | "approved" | "rejected" | "missed" | null;
    outcome: "baseline" | "changed" | "unchanged" | "not-comparable" | null;
    withdrawn: number;
  };
  findingId: string | null;
  // Reviewed against this particular revision, including interpretation-only edits.
  topic: { decision: string; findingId: string | null; revision: string | null; connection: string } | null;
  previousExampleId?: string;
};

type Source = { brand: string; category: string; observedAt: string; headline: string; evidence: string };
type Experiment = { change: string; holdFixed: readonly string[]; metric: string; downside: string; skip: string };
type Recommendation = {
  id: string;
  source: Source;
  decision: string;
  connection: string;
  limit: string;
  experiment: Experiment;
};

export type EditorialExample = Recommendation & {
  goal: string;
  targetCategory: string;
  appliesTo: "changed" | "quiet";
  fictional: boolean;
  status: "draft" | "approved" | "withdrawn";
  sourceStatus: "active" | "blocked" | "removed";
  approvedAt: string; // when the second reviewer approved this revision
  secondReviewed: boolean;
  expiresAt: string | null;
};

type Fact = Omit<Finding, "id" | "revision" | "beforeAt"> & { brand: string; beforeAt: string };
export type RecommendationResult = { fact: Fact | null } & (
  | { recommendation: Recommendation; reason: null }
  | { recommendation: null; reason: string }
);

const weekMs = 7 * 24 * 60 * 60 * 1000;
const text = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0 && !/(?:https?:\/\/|data:image\/)/i.test(s);
const key = (s: string) => s.trim().toLowerCase();

// Match the UTC instants emitted by Watch. Reject calendar rollover (e.g. 31 February).
function time(value: string | null): number {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.replace(/(T\d\d:\d\d:\d\d)Z$/, "$1.000Z") ? ms : NaN;
}

function eligible(e: EditorialExample, input: RecommendationInput, approvedBy: number, now: number, preview: boolean) {
  const { source, experiment } = e;
  if (!source || !experiment || e.status !== "approved" || e.secondReviewed !== true || e.sourceStatus !== "active") return false;
  if (e.fictional !== false && !(preview && e.fictional === true)) return false;
  if (e.goal !== input.goal || e.decision !== input.topic?.decision || e.appliesTo !== input.store.state) return false;
  if (![e.id, e.targetCategory, source.brand, source.category, source.headline, source.evidence, e.connection, e.limit,
    experiment.change, experiment.metric, experiment.downside, experiment.skip].every(text)) return false;
  if (!Array.isArray(experiment.holdFixed) || !experiment.holdFixed.length || !experiment.holdFixed.every(text)) return false;
  if (key(e.targetCategory) !== key(input.category) || key(source.category) === key(input.category)
    || key(source.brand) === key(input.store.brand)) return false;

  const observed = time(source.observedAt);
  const approved = time(e.approvedAt);
  return observed <= approved && approved < approvedBy && approved <= now && (e.expiresAt === null || time(e.expiresAt) > now);
}

// Project only approved public fields, even if the server's rows carry extra columns.
function present(e: EditorialExample, connection: string): Recommendation {
  const { brand, category, observedAt, headline, evidence } = e.source;
  const { change, holdFixed, metric, downside, skip } = e.experiment;
  return {
    id: e.id, decision: e.decision, source: { brand, category, observedAt, headline, evidence },
    connection: [connection.trim(), e.connection.trim()].filter(Boolean).join(" "), limit: e.limit,
    experiment: { change, holdFixed: [...holdFixed], metric, downside, skip },
  };
}

export function selectRecommendation(
  input: RecommendationInput,
  examples: readonly EditorialExample[],
  options: { allowFictional?: boolean } = {},
): RecommendationResult {
  const { store, check, findingId, topic } = input;
  const pass = (reason: string, fact: Fact | null = null): RecommendationResult => ({ fact, recommendation: null, reason });
  if (check.allowed !== true || store.state === "unavailable") return pass("This store is currently unavailable.");
  if (store.state === "missed") return pass("We missed this week’s check.");
  const start = time(input.week + "T00:00:00Z");
  const cutoff = start + weekMs;
  const now = time(input.asOf);
  const checked = time(store.checkedAt);
  if (check.state !== "approved" || !text(store.brand) || new Date(start).getUTCDay() !== 1
    || !(start <= checked && checked < cutoff && checked <= now)) {
    return pass("There is no verified comparison for this week.");
  }

  let fact: Fact | null = null;
  let revision: string | null = null;
  if (store.state === "changed" && check.outcome === "changed" && text(findingId)) {
    const matches = store.findings.filter(f => f.id === findingId);
    const f = matches[0];
    if (matches.length !== 1 || !text(f.fact) || !f.beforeAt || !(time(f.beforeAt) < checked)
      || time(f.afterAt) !== checked || (f.before === null && f.after === null)
      || (f.before !== null && !text(f.before)) || (f.after !== null && !text(f.after))) {
      return pass("This change has no verified comparison.");
    }
    fact = { brand: store.brand, fact: f.fact, before: f.before, after: f.after, beforeAt: f.beforeAt, afterAt: f.afterAt };
    revision = f.revision;
  } else if (store.state !== "quiet" || check.outcome !== "unchanged" || check.withdrawn !== 0
    || findingId !== null || store.findings.length !== 0 || !(time(store.lastChecked) < checked)) {
    // The display state can also be quiet when every change was withdrawn.
    return pass("There is no verified comparison for this week.");
  }

  if (input.goal !== "increase-paid-subscriptions" || !text(input.category) || !topic || !text(topic.decision)
    || topic.findingId !== findingId || topic.revision !== revision || (fact && (!text(revision) || !text(topic.connection)))) {
    return pass("We couldn’t confirm which shopper question to test.", fact);
  }

  // Approved before the week ended or, when the issue was written later than that, before it was written. So nothing
  // approved after an issue came out is ever added to it.
  const written = time(input.publishedAt ?? null);
  const approvedBy = written > cutoff ? written : cutoff;

  // Ambiguous IDs cannot be safely replayed, even when only one row is active.
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const e of examples) {
    if (seen.has(e.id)) duplicates.add(e.id);
    seen.add(e.id);
  }
  const choices = examples.filter(e => !duplicates.has(e.id) && eligible(e, input, approvedBy, now, options.allowFictional === true));
  const choice = choices.find(e => e.id === input.previousExampleId)
    ?? choices.sort((a, b) => time(b.source.observedAt) - time(a.source.observedAt) || (a.id < b.id ? -1 : 1))[0];
  if (!choice) return pass("No reviewed example fits this shopper question this week.", fact);
  return { fact, recommendation: present(choice, fact ? topic.connection : ""), reason: null };
}
