// The review learner, the pure half: no database, no network, no files. No imports either, so the
// app, its tests and the platform scripts all read this one file.
//
// People review blocks in the app (block_reviews, migration 22). The learner reads what they did and
// keeps it as lessons, so the manual work is never lost and the expensive part, recapturing a store
// because a page came out wrong, happens less often:
//   - causes        why blocks come out bad, how often, where, and the harvester or tagger change
//                   that would stop it (proposed for a person to approve, never applied by itself)
//   - store notes   what a retake of a store should do differently (npm run retakes prints them)
//   - team rules    how the team decides, in its own terms (what it keeps, what it hides)
//   - tagger fixes  the types people correct, and what the tagger should be told
//   - questions     where the team's decisions disagree, for a person to settle
// The learner never reviews a block itself: it learns from the team's decisions only.
//
// The decisions come from three places (server/learner-run.ts, loadDecisions):
//   - block reviews (block_reviews, migration 22), with the parts a reviewer marked (migration 25)
//     and, for a page retake, whether it worked (migration 29: the capture that answered it was
//     approved, or rejected or retaken again);
//   - page decisions in Incoming (captures.review_status, migration 26): a rejection, with its reason
//     (a retake there is already a block review);
//   - site reviews (site_reviews, migration 25): a verdict on a whole store, or a flag on it or a page.
// Each says how its page was captured when the crawler recorded it (captures.settings, migration 29).
//
// It runs once a day in the app (server/learner-daily.ts), or when a person runs npm run learn
// (server/learner-run.ts does the work for both). The lessons live in learner_runs (migration 24),
// staff read them at /review/lessons. A run only ever adds to what was learned: a cause the model
// leaves out of its answer is kept as it was.

/** Where a decision was made: a block review, a page decision in Incoming, or a site review. */
export type Source = "block" | "capture" | "site";

/** One person's decision, with what is known about the block and its capture. */
export interface Decision {
  /** block_reviews.id; for a page decision captures.id, for a site review site_reviews.id. */
  id: string;
  /** Where it was made. Absent: a block review. */
  source?: Source;
  /** When the review last changed (an undo changes it again, and the learner reads it again). */
  at: string;
  /** Who decided: the part of their email before the @. */
  by: string;
  /** "own": the person's own review. "on-ai": the person decided a review an AI made. */
  kind: "own" | "on-ai";
  action: string;
  status: string;
  issue: string | null;
  comment: string | null;
  note: string | null;
  scope: string;
  /** What a block review is about (migration 50). Page and site: the block it names is a stand-in, left out of the fields below. Absent: the block. */
  about?: "block" | "page" | "site";
  host: string;
  url: string;
  pageType: string | null;
  viewport: string;
  /** How many blocks a hide of a full page or a whole site took off the wall. */
  covers?: number;
  blockType: string | null;
  top: number | null;
  height: number | null;
  /** The page's height in CSS pixels, as the capture recorded it. */
  pageHeight: number | null;
  /** How the harvester cut the page into blocks (captures.<viewport>.strategy). */
  strategy: string | null;
  capturedAt: string | null;
  previousType: string | null;
  proposedType: string | null;
  blockId: string | null;
  /** The block's screenshot, and its 600px thumbnail: the model is shown the thumbnail. */
  imageKey: string | null;
  thumbKey: string | null;
  /** The parts of the block the reviewer marked, a line each (markedLines in lib/review-rules.ts): what it is, what is wrong, where. */
  marked?: string[];
  /** A page retake's outcome (migration 29): the capture that answered it was approved ('worked'), or rejected or retaken again ('failed'). */
  outcome?: "worked" | "failed" | null;
  /** Why that capture was turned down, as the reviewer wrote it. */
  outcomeNote?: string | null;
  /** A site review's verdict: valuable, problem or not-valuable. */
  verdict?: string | null;
  /** How the crawler captured the page, in a few words (settingsLine). */
  settings?: string | null;
}

/** USD per million tokens, standard rate (https://claude.com/pricing). LEARN_PRICE_INPUT / LEARN_PRICE_OUTPUT override. */
const PRICES: [RegExp, { input: number; output: number }][] = [
  [/^claude-sonnet-5-5/, { input: 2, output: 10 }],
  [/^claude-haiku-5-5/, { input: 0.1, output: 0.5 }],
];
export type Price = { input: number; output: number };
export function priceOf(model: string, env: Record<string, string | undefined> = {}): Price {
  if (env.LEARN_PRICE_INPUT && env.LEARN_PRICE_OUTPUT) return { input: Number(env.LEARN_PRICE_INPUT), output: Number(env.LEARN_PRICE_OUTPUT) };
  const hit = PRICES.find(([re]) => re.test(model));
  if (!hit) throw new Error(`No price known for ${model}: set LEARN_PRICE_INPUT and LEARN_PRICE_OUTPUT (USD per million tokens) so the cost cap holds.`);
  return hit[1];
}
/** What a request cost, from its usage. */
export const costOf = (u: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }, p: Price) =>
  ((u.input_tokens + (u.cache_creation_input_tokens ?? 0) * 1.25 + (u.cache_read_input_tokens ?? 0) * 0.1) * p.input + u.output_tokens * p.output) / 1e6;
/** An upper-end guess before sending: about 3 characters a token for text, width x height / 750 for an image, and a typical answer. */
export const estimateUsd = (textChars: number, images: { width: number; height: number }[], p: Price, outputTokens = 6_000) =>
  ((Math.ceil(textChars / 3) + images.reduce((n, i) => n + Math.ceil((i.width * i.height) / 750), 0)) * p.input + outputTokens * p.output) / 1e6;

const PREFIX: Record<Source, string> = { block: "r", capture: "c", site: "s" };
/** The short id a lesson cites: r: a block review, c: a page decision in Incoming, s: a site review; then the first 8 characters of its id. */
export const ref = (id: string, source: Source = "block") => `${PREFIX[source]}:${id.slice(0, 8)}`;
export const refOf = (d: Pick<Decision, "id" | "source">) => ref(d.id, d.source ?? "block");
/** An id a lesson may cite. */
const CITE = /^[rcs]:[0-9a-f]{8}$/;

const VERDICTS: Record<string, string> = {
  valuable: "valuable (worth having in the library)",
  problem: "worth having, but with something wrong",
  "not-valuable": "not valuable (nothing a user would learn from)",
};

/** What became of a page retake once the crawler answered it. */
function retakeResult(d: Decision): string {
  if (d.outcome === "worked") return ", and it worked: the new capture was approved";
  if (d.outcome === "failed") return ", and it did not work: the new capture was turned down";
  return "";
}

/** What a block review is about, inside a sentence. */
const ABOUT = { block: "this block", page: "the full page", site: "the whole site" } as const;

/** How a hide or a flag that no longer stands ended, from the note the app closed it with (server/reviews.ts, recapture.ts). */
function endOf(note: string | null): "undone" | "back" | "retaken" | "recaptured" | "kept" {
  const said = note ?? "";
  if (/^Undone\b/.test(said)) return "undone";
  if (/Brought back by /.test(said)) return "back";
  if (/^Sent for a page retake instead\./.test(said)) return "retaken";
  if (/No longer in force:|^Withdrawn|^Closed when /.test(said)) return "recaptured";
  return "kept";
}

/** The decision in a few words, the way a person would say it. */
export function meaning(d: Decision): string {
  const undone = d.status === "rejected";
  if (d.source === "capture") return "rejected the page's new capture in Incoming (it is never shown)";
  if (d.source === "site") {
    const what = d.scope === "page" ? "a page of the store" : "the store";
    const verdict = d.verdict ? VERDICTS[d.verdict] ?? d.verdict : null;
    if (d.kind === "on-ai") return undone ? `dismissed an AI's flag of ${what}` : verdict ? `judged the store ${verdict}, on an AI's flag` : `looked at an AI's flag of ${what} and left it ${d.status}`;
    if (verdict) return undone ? `judged the store ${verdict}, then took that back` : `judged the store ${verdict}`;
    return undone ? `flagged ${what}, then dismissed the flag` : `flagged ${what}`;
  }
  const about = d.about ?? "block";
  const what = d.scope === "section" ? "every copy of this section in the store" : ABOUT[about];
  if (d.kind === "on-ai") {
    if (d.status === "applied") return `confirmed an AI ${d.action} of ${what}${d.action === "retake" ? retakeResult(d) : ""}`;
    if (d.status !== "rejected") return `looked at an AI ${d.action} of ${what} and left it ${d.status}`;
    if (d.action !== "hide") return `turned down an AI ${d.action} of ${what}`;
    const end = endOf(d.note);
    return end === "retaken" ? `sent ${what} for a retake, on an AI's flag` : end === "kept" ? `turned down an AI's flag of ${what} (kept it on the wall)`
      : end === "recaptured" ? `looked at an AI hide of ${what}, which ended when the page was captured again` : `overturned an AI hide of ${what} (brought it back)`;
  }
  switch (d.action) {
    case "keep": return undone ? `kept ${what}, then took that back` : `kept ${what}`;
    case "hide": {
      // A hide not applied is a flag: it asks someone to look, and nothing left the wall.
      if (d.status === "open") return `flagged ${what} for someone to decide (not hidden)`;
      if (d.status === "needs_person") return `flagged ${what}, and it waits for a person (not hidden)`;
      if (!undone) return `hid ${what} from the wall`;
      const end = endOf(d.note);
      return end === "retaken" ? `flagged ${what}, and it was sent for a retake (the retake is a decision of its own)`
        : end === "kept" ? `flagged ${what}, and whoever looked kept it on the wall`
        : end === "recaptured" ? `hid or flagged ${what}, until the page was captured again`
        : end === "undone" ? `hid or flagged ${what}, then took that back` : `hid ${what}, then it was brought back`;
    }
    case "retake": {
      const ask = `asked for a retake of ${what}${about === "block" ? " (the crawler captures its page again)" : ""}`;
      return undone ? `${ask}, then it was cancelled` : d.status === "open" ? `${ask} (waiting)` : `${ask}${retakeResult(d)}`;
    }
    case "retag": {
      const fix = `corrected the type ${d.previousType ?? "?"} to ${d.proposedType ?? "?"}`;
      return undone ? `${fix}, then undid it` : fix;
    }
    default: return `${d.action} of ${what} (${d.status})`;
  }
}

/** A decision that says something is wrong (with a block, a page or a store), and still stands. A store judged valuable is not one. */
export function isProblem(d: Decision): boolean {
  if (d.status === "rejected") return false;
  if (d.action === "keep") return false;
  if (d.action === "verdict") return d.verdict !== "valuable";
  return true;
}

/**
 * How the crawler captured a page (captures.settings, migration 29: the manifest's `capture`), in a
 * few words: which crawler, its commit, and the options that were switched on. Numbers are left out:
 * they are the same on nearly every capture. Null when the crawler did not record it.
 */
export function settingsLine(settings: unknown): string | null {
  if (!settings || typeof settings !== "object") return null;
  const { crawler, commit, options } = settings as { crawler?: unknown; commit?: unknown; options?: unknown };
  const who = [typeof crawler === "string" && crawler ? crawler : null, typeof commit === "string" && commit ? `(${commit})` : null].filter(Boolean).join(" ");
  const on = Object.entries(options && typeof options === "object" ? options : {}).flatMap(([k, v]) =>
    v === true ? [k] : Array.isArray(v) && v.length ? [`${k} ${v.join("+")}`] : k === "only" && typeof v === "string" && v ? [`${v} only`] : []);
  const line = [who ? `crawler ${who}` : null, on.length ? `with ${on.join(", ")}` : null].filter(Boolean).join(" ");
  return line || null;
}

const path = (url: string) => { try { const u = new URL(url); return u.pathname + u.search; } catch { return url; } };

/** The text the model reads for one decision (the screenshot goes beside it). */
export function describe(d: Decision): string {
  const source = d.source ?? "block";
  const about = d.about ?? "block";
  const share = d.pageHeight && d.height ? ` (${Math.round((d.height / d.pageHeight) * 100)}% of a ${d.pageHeight}px page)` : "";
  const place = d.top != null && d.height != null ? `${d.top}px from the top, ${d.height}px tall${share}` : "position not recorded";
  const lines: (string | null)[] = [
    `${refOf(d)} · ${d.by} ${meaning(d)}${d.issue ? ` · issue: ${d.issue}` : ""}`,
    d.comment ? `  ${source === "capture" ? "why" : "comment"}: "${d.comment}"` : null,
    d.note && d.note !== d.comment ? `  note: "${d.note}"` : null,
    d.outcome === "failed" && d.outcomeNote ? `  why the new capture was turned down: "${d.outcomeNote}"` : null,
    ...(d.marked ?? []).map((m) => `  marked: ${m}`),
  ];
  if (source === "site") {
    lines.push(d.url ? `  store ${d.host}, page ${path(d.url)}` : `  store ${d.host}, the whole site`);
  } else {
    lines.push(`  store ${d.host}, ${d.pageType ?? "?"} page ${path(d.url)}${d.viewport ? `, ${d.viewport}` : ""}`);
    if (source === "block") {
      lines.push(about === "block" ? `  about: this one block · type ${d.blockType ?? "?"}, ${place}`
        : `  about: ${ABOUT[about]}, not any one block of it${d.covers ? ` (${d.covers} blocks)` : ""}`);
    }
    lines.push(`  cut by: ${d.strategy ?? "?"}${d.capturedAt ? ` · captured ${d.capturedAt.slice(0, 10)}` : ""}${d.settings ? ` · ${d.settings}` : ""}${source === "block" && about !== "block" ? "" : d.thumbKey ? "" : " · no screenshot"}`);
  }
  return lines.filter(Boolean).join("\n");
}

// ---------------------------------------------------------------- numbers

export type Count = [string, number];

export interface Stats {
  decisions: number;
  people: string[];
  first: string | null;
  last: string | null;
  byAction: Count[];
  byIssue: Count[];
  undone: number;
  withComment: number;
  overturnedAi: number;
  retakesByStore: Count[];
  problemsByStore: Count[];
  problemsByPageType: Count[];
  problemsBySection: Count[];
  problemsByViewport: Count[];
  problemsByStrategy: Count[];
  typeFixes: [string, string, number][];
  // From migration 29 on. Optional: lessons saved before then lack them until the next run.
  /** Page retakes by what became of them: worked, did not work, no outcome yet, waiting for the crawler or for a person, cancelled. */
  retakeOutcomes?: Count[];
  /** The issues of retakes that did not work: recapturing the same way does not fix these. */
  failedRetakesByIssue?: Count[];
  /** What reviewers marked on blocks: "<part>, <what is wrong with it>". */
  markedParts?: Count[];
  /** Verdicts on whole stores: valuable, problem, not-valuable. */
  siteVerdicts?: Count[];
  /** Page decisions people made in Incoming (approved, rejected, retake), counted in the database: approvals carry no reason, so the model is not sent them. */
  incoming?: Count[];
}

function tally(values: (string | null | undefined)[], top = Infinity): Count[] {
  const m = new Map<string, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top);
}

/** What became of a page retake, in a word or two. */
const fate = (d: Decision) =>
  d.status === "rejected" ? "cancelled" : d.status === "open" ? "waiting for the crawler" : d.status === "needs_person" ? "waiting for a person"
    : d.outcome === "worked" ? "worked" : d.outcome === "failed" ? "did not work" : "no outcome yet";
/** A marked part's line up to its colon: "Button, cut off". */
const partOf = (line: string) => (line.includes(":") ? line.slice(0, line.indexOf(":")) : line);

/** Counts over every decision, recomputed each run (it costs nothing). */
export function summarize(all: Decision[]): Stats {
  const problems = all.filter(isProblem);
  const retakes = all.filter((d) => d.action === "retake");
  const standing = all.filter((d) => d.status !== "rejected");
  const times = all.map((d) => d.at).sort();
  const fixes = new Map<string, number>();
  for (const d of all) {
    if (d.action !== "retag" || d.status === "rejected" || !d.proposedType || d.proposedType === d.previousType) continue;
    const key = `${d.previousType ?? "?"}\u0000${d.proposedType}`;
    fixes.set(key, (fixes.get(key) ?? 0) + 1);
  }
  return {
    decisions: all.length,
    people: [...new Set(all.map((d) => d.by))].sort(),
    first: times[0] ?? null,
    last: times.at(-1) ?? null,
    byAction: tally(all.map((d) => d.action)),
    byIssue: tally(problems.map((d) => d.issue)),
    undone: all.filter((d) => d.kind === "own" && d.status === "rejected").length,
    withComment: all.filter((d) => d.comment).length,
    overturnedAi: all.filter((d) => d.kind === "on-ai" && d.status === "rejected").length,
    retakesByStore: tally(all.filter((d) => d.action === "retake" && d.status !== "rejected").map((d) => d.host), 15),
    problemsByStore: tally(problems.map((d) => d.host), 15),
    problemsByPageType: tally(problems.map((d) => d.pageType)),
    problemsBySection: tally(problems.map((d) => d.blockType), 15),
    problemsByViewport: tally(problems.map((d) => d.viewport)),
    problemsByStrategy: tally(problems.map((d) => d.strategy)),
    typeFixes: [...fixes].map(([k, n]) => { const [from, to] = k.split("\u0000"); return [from, to, n] as [string, string, number]; })
      .sort((a, b) => b[2] - a[2] || a[0].localeCompare(b[0])),
    retakeOutcomes: tally(retakes.map(fate)),
    failedRetakesByIssue: tally(retakes.filter((d) => d.status !== "rejected" && d.outcome === "failed").map((d) => d.issue ?? "none given")),
    markedParts: tally(standing.flatMap((d) => (d.marked ?? []).map(partOf)), 15),
    siteVerdicts: tally(standing.filter((d) => d.action === "verdict").map((d) => d.verdict)),
  };
}

// ---------------------------------------------------------------- lessons

export type Confidence = "low" | "medium" | "high";
export type FixWhere = "harvester" | "tagger" | "review-app" | "none";

export interface Cause {
  id: string;
  title: string;
  issue: string;
  whatGoesWrong: string;
  likelyCause: string;
  fix: { where: FixWhere; change: string };
  stores: string[];
  examples: string[];
  /** Decisions this cause explains, over every run. */
  seen: number;
  confidence: Confidence;
  firstSeen: string;
  lastSeen: string;
}
export interface StoreNote { host: string; note: string; forRetake: string; examples: string[]; updatedAt: string }
export interface TeamRule { id: string; rule: string; examples: string[]; seen: number; lastSeen: string }
export interface TaggerFix { from: string; to: string; suggestion: string; examples: string[]; seen: number; lastSeen: string }
export interface Run { at: string; decisions: number; model: string | null; usd: number }

export interface Lessons {
  version: 1;
  updatedAt: string;
  /** The `at` of the newest decision the model has read; the next run starts after it. */
  learnedThrough: string | null;
  /**
   * The id of that decision. Several decisions can share one `at` (a blank hide and the retake it
   * opens are saved together), so the place to start again is (at, id), the order `unread` reads in.
   * Missing from lessons saved before it existed: those start after `learnedThrough` alone.
   */
  learnedThroughId?: string | null;
  /** Decisions the model has read, over every run (one read again after an undo counts again). */
  learnedFrom: number;
  summary: string;
  runs: Run[];
  stats: Stats;
  causes: Cause[];
  storeNotes: StoreNote[];
  teamRules: TeamRule[];
  taggerFixes: TaggerFix[];
  questions: string[];
}

export function emptyLessons(now: string): Lessons {
  return { version: 1, updatedAt: now, learnedThrough: null, learnedThroughId: null, learnedFrom: 0, summary: "", runs: [], stats: summarize([]), causes: [], storeNotes: [], teamRules: [], taggerFixes: [], questions: [] };
}

/** The order decisions are read in: by when they changed, then by id. */
const byChange = (a: Pick<Decision, "at" | "id">, b: Pick<Decision, "at" | "id">) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id);

/**
 * The decisions the model has not read yet, oldest first: those after (learnedThrough,
 * learnedThroughId) in reading order. Without an id (lessons from before it was kept), after
 * learnedThrough alone.
 */
export function unread(all: Decision[], learnedThrough: string | null, learnedThroughId: string | null = null): Decision[] {
  const after = (d: Decision) =>
    !learnedThrough || (learnedThroughId ? byChange(d, { at: learnedThrough, id: learnedThroughId }) > 0 : d.at > learnedThrough);
  return all.filter(after).sort(byChange);
}

/** Consecutive groups of at most `size`: one request each. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ---------------------------------------------------------------- what the model is asked

const ISSUE_LIST = "blank, whole-page, cut-mid-section, sliver, overlay, low-value, wrong-type, duplicate, other";

export const LEARN_SYSTEM = `You are the learning half of Blimp's block review. Blimp is a design reference library: a harvester (a Playwright crawler) captures online store pages at desktop (1440px wide) and mobile (390px) width, takes a full-page screenshot, and cuts each page into blocks (sections such as a header, a hero, a product grid), which designers browse on a "wall".

Staff review blocks by hand in the app. For each block they can keep it, hide it from the wall (it stays on its page), ask for a retake, or correct its type. They pick an issue from: ${ISSUE_LIST}, and may add a comment. They can undo a decision, which is a signal too: it means the first call was wrong.

They can mark parts of a block too: a box around what they mean, saying what it is (a button, a popup, a price), what is wrong with it (blank, cut off, overlay, broken) and where it sits on the page. Marked parts are the most precise evidence you get.

Every block review says what it is about, on a line of its own: this one block, the full page, or the whole site. Read it before anything else:
- About one block: the complaint is about that block only. Its type, place and screenshot are the evidence, and the rest of the page may be fine. A retake of a block still captures its whole page again, because the harvester captures pages, but the block is what has to come out right.
- About the full page: the reviewer judged the page as a whole. No block is named and no screenshot is sent, so do not blame a section for it.
- About the whole site: the same for every page of the store. One decision can stand once per page: count it as one opinion about the store.
A flag is not a hide: it asks someone to look, and what was decided is said with it.

Whole pages are decided as well. A new capture waits in Incoming until staff approve it, reject it or send it for a retake, and a rejection or a retake always says why. Once the crawler has answered a page retake, it says whether it worked: the new capture was approved (it worked) or turned down again (it did not, and you are told why). A retake that did not work means capturing the page the same way again does not fix that cause, which makes a harvester change for it all the more valuable.

Staff also review whole stores: a verdict (valuable: worth having in the library; problem: worth having, but something is wrong; not valuable: nothing a user would learn from), or a flag on the store or one of its pages. What the team keeps and the stores it calls valuable are what it wants more of: learn from them as well as from what it turns down.

When known, a decision says how its page was captured: the crawler's commit and the options it ran with. A cause that stops after a crawler change was most likely fixed by it.

You do not review blocks. The team does. Your job is to learn from what the team did, so that its knowledge is kept and used:
1. Causes: why blocks come out bad. Look at the screenshots, the positions and the way the page was cut, and say what the harvester most likely did wrong (a popup or consent banner it did not hide, images that had not loaded yet, a lazy section it did not scroll to, a page cut in the wrong place, a whole page saved as one block, a sliver of padding saved as a block). Retakes are expensive: the harvester recaptures a whole store, not one page. So the most valuable thing you can find is a cause that a change to the harvester would stop for every store. Propose that change concretely (what to detect, what to hide or wait for, what to stop cutting), and say where it goes: harvester, tagger, review-app, or none.
2. Store notes: what a retake of a particular store should do differently, when the decisions show something specific to it.
3. Team rules: how the team decides, in its own terms, so its judgement is written down. Only rules the decisions show; say "keeps" or "hides" as the team does.
4. Tagger fixes: when people correct a block's type, what the tagger confused and one sentence the tagger's instructions should gain.
5. Questions: where the team's decisions disagree with each other, or something cannot be told from the evidence. Ask, do not decide.

You get the lessons learned so far and a batch of new decisions, each about one block with that block's screenshot. Answer only with what this batch adds or changes. Everything you leave out is kept exactly as it is, so do not repeat it:
- Send a cause, store note, team rule or tagger fix only when it is new, when decisions of this batch are cases of it, or when this batch shows it should be rewritten or was wrong. Reuse its id (for a store note its host, for a tagger fix its from and to) so it replaces the old one.
- questions is the one exception: always send the full list of questions still open, because an empty list means none are left.
- new_cases is how many decisions of THIS batch the entry explains (0 if none).
- examples are the ids of decisions that show it (r:, c: or s: and 8 characters, as given), at most 5, newest first.
- Base everything on the evidence. A cause seen once is low confidence. Do not invent stores, numbers or decisions.
- A decision that was undone, or a test, can be ignored when it carries no signal.
- Write plainly and briefly, for the team: no jargon they would not use, and no em dashes.`;

const str = { type: "string" } as const;
const strs = { type: "array", items: str } as const;
export const LEARN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "causes", "store_notes", "team_rules", "tagger_fixes", "questions"],
  properties: {
    summary: { type: "string", description: "Two or three sentences: what this batch taught, for the team." },
    causes: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["id", "title", "issue", "what_goes_wrong", "likely_cause", "fix_where", "fix_change", "stores", "examples", "new_cases", "confidence"],
        properties: {
          id: { type: "string", description: "kebab-case, stable: reuse an existing id" },
          title: str, issue: str, what_goes_wrong: str, likely_cause: str,
          fix_where: { type: "string", enum: ["harvester", "tagger", "review-app", "none"] },
          fix_change: str, stores: strs, examples: strs,
          new_cases: { type: "integer" },
          confidence: { type: "string", enum: ["low", "medium", "high"] },
        },
      },
    },
    store_notes: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["host", "note", "for_retake", "examples"], properties: { host: str, note: str, for_retake: str, examples: strs } },
    },
    team_rules: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["id", "rule", "examples", "new_cases"], properties: { id: { type: "string", description: "kebab-case, stable: reuse an existing id" }, rule: str, examples: strs, new_cases: { type: "integer" } } },
    },
    tagger_fixes: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["from", "to", "suggestion", "examples", "new_cases"], properties: { from: str, to: str, suggestion: str, examples: strs, new_cases: { type: "integer" } } },
    },
    questions: strs,
  },
} as const;

export interface Answer {
  summary: string;
  causes: { id: string; title: string; issue: string; what_goes_wrong: string; likely_cause: string; fix_where: FixWhere; fix_change: string; stores: string[]; examples: string[]; new_cases: number; confidence: Confidence }[];
  store_notes: { host: string; note: string; for_retake: string; examples: string[] }[];
  team_rules: { id: string; rule: string; examples: string[]; new_cases: number }[];
  tagger_fixes: { from: string; to: string; suggestion: string; examples: string[]; new_cases: number }[];
  questions: string[];
}

/** The lessons so far, as the model reads them: what it may keep, sharpen or add to. */
export function lessonsForPrompt(l: Lessons): string {
  return JSON.stringify({
    causes: l.causes.map((c) => ({ id: c.id, title: c.title, issue: c.issue, what_goes_wrong: c.whatGoesWrong, likely_cause: c.likelyCause, fix_where: c.fix.where, fix_change: c.fix.change, stores: c.stores.slice(0, 10), seen: c.seen, confidence: c.confidence, examples: c.examples })),
    store_notes: l.storeNotes.map((n) => ({ host: n.host, note: n.note, for_retake: n.forRetake })),
    team_rules: l.teamRules.map((r) => ({ id: r.id, rule: r.rule, seen: r.seen })),
    tagger_fixes: l.taggerFixes.map((t) => ({ from: t.from, to: t.to, suggestion: t.suggestion, seen: t.seen })),
    questions: l.questions,
  }, null, 1);
}

/** Checks an answer's shape (the API enforces the schema; this guards the merge). */
export function isAnswer(v: unknown): v is Answer {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  return typeof a.summary === "string" && ["causes", "store_notes", "team_rules", "tagger_fixes", "questions"].every((k) => Array.isArray(a[k]));
}

export const kebab = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "cause";
const union = (a: string[], b: string[], max: number) => [...new Set([...b, ...a])].slice(0, max);
const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The lessons after one batch. What the model sent replaces what it rewrote; anything it left out
 * is kept as it was, so nothing learned is lost to one answer. Counts add up over runs.
 */
export function mergeAnswer(prev: Lessons, a: Answer, batch: Decision[], now: string): Lessons {
  const known = new Set(batch.map(refOf));
  const cite = (ids: string[]) => ids.filter((id) => CITE.test(id));
  const clampNew = (n: number) => Math.max(0, Math.min(Math.round(Number(n) || 0), batch.length));

  const causes = new Map(prev.causes.map((c) => [c.id, c]));
  for (const c of a.causes) {
    const id = kebab(c.id || c.title);
    const old = causes.get(id);
    const added = clampNew(c.new_cases);
    causes.set(id, {
      id, title: c.title, issue: c.issue, whatGoesWrong: c.what_goes_wrong, likelyCause: c.likely_cause,
      fix: { where: c.fix_where, change: c.fix_change },
      stores: union(old?.stores ?? [], c.stores, 25),
      examples: union(old?.examples ?? [], cite(c.examples), 5),
      seen: (old?.seen ?? 0) + added,
      confidence: c.confidence,
      firstSeen: old?.firstSeen ?? now,
      lastSeen: added > 0 || cite(c.examples).some((e) => known.has(e)) ? now : old?.lastSeen ?? now,
    });
  }

  const notes = new Map(prev.storeNotes.map((n) => [n.host, n]));
  for (const n of a.store_notes) {
    const host = n.host.trim().toLowerCase().replace(/^www\./, "");
    if (!host) continue;
    notes.set(host, { host, note: n.note, forRetake: n.for_retake, examples: union(notes.get(host)?.examples ?? [], cite(n.examples), 5), updatedAt: now });
  }

  const rules = new Map(prev.teamRules.map((r) => [r.id, r]));
  for (const r of a.team_rules) {
    const id = kebab(r.id || r.rule);
    const old = rules.get(id) ?? [...rules.values()].find((x) => sameText(x.rule, r.rule));
    const added = clampNew(r.new_cases);
    if (old && old.id !== id) rules.delete(old.id);
    rules.set(id, { id, rule: r.rule, examples: union(old?.examples ?? [], cite(r.examples), 5), seen: (old?.seen ?? 0) + added, lastSeen: added > 0 ? now : old?.lastSeen ?? now });
  }

  const fixes = new Map(prev.taggerFixes.map((t) => [`${t.from}>${t.to}`, t]));
  for (const t of a.tagger_fixes) {
    const key = `${t.from}>${t.to}`, old = fixes.get(key);
    const added = clampNew(t.new_cases);
    fixes.set(key, { from: t.from, to: t.to, suggestion: t.suggestion, examples: union(old?.examples ?? [], cite(t.examples), 5), seen: (old?.seen ?? 0) + added, lastSeen: added > 0 ? now : old?.lastSeen ?? now });
  }

  // The last decision of the batch in reading order: the next run starts after it.
  const last = batch.reduce<Decision | null>((m, d) => (!m || byChange(d, m) > 0 ? d : m), null);
  return {
    ...prev,
    updatedAt: now,
    learnedThrough: last ? last.at : prev.learnedThrough,
    learnedThroughId: last ? last.id : prev.learnedThroughId ?? null,
    learnedFrom: prev.learnedFrom + batch.length,
    summary: a.summary || prev.summary,
    causes: [...causes.values()].sort((x, y) => y.seen - x.seen || x.title.localeCompare(y.title)),
    storeNotes: [...notes.values()].sort((x, y) => x.host.localeCompare(y.host)),
    teamRules: [...rules.values()].sort((x, y) => y.seen - x.seen || x.rule.localeCompare(y.rule)),
    taggerFixes: [...fixes.values()].sort((x, y) => y.seen - x.seen),
    // The model answers with the full list of open questions; an empty list means it has none left.
    questions: a.questions.map((q) => q.trim()).filter(Boolean).slice(0, 20),
  };
}

/** What a retake of `host` should do differently, when the learner knows. */
export function noteFor(l: Pick<Lessons, "storeNotes"> | null, host: string): string | null {
  const h = host.toLowerCase().replace(/^www\./, "");
  const n = l?.storeNotes.find((x) => x.host === h);
  return n ? n.forRetake || n.note : null;
}

// ---------------------------------------------------------------- for people

const table = (head: string[], rows: (string | number)[][]) =>
  rows.length ? [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map((c) => String(c).replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`)].join("\n") : "_None yet._";
const counts = (c: Count[]) => (c.length ? c.map(([k, n]) => `${k} ${n}`).join(", ") : "none");
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "never");

/** The lessons as Markdown, to share outside the app (npm run learn -- --md FILE). */
export function renderMarkdown(l: Lessons): string {
  const s = l.stats;
  const spent = l.runs.reduce((sum, r) => sum + r.usd, 0);
  const out: string[] = [
    "# What the learner has learned",
    "",
    `Updated ${day(l.updatedAt)} from ${s.decisions} review decisions by ${s.people.join(", ") || "nobody yet"} (${day(s.first)} to ${day(s.last)}). The model has read ${l.learnedFrom} of them so far; it has cost $${spent.toFixed(2)} in all.`,
    "",
    "Written by the review learner (once a day in the app, or `npm run learn`) from the team's decisions in the review app. It never reviews a block itself. The changes it proposes below wait for a person to approve them; nothing here is applied by itself.",
    "",
  ];
  if (l.summary) out.push("## Latest", "", l.summary, "");

  out.push("## Why blocks come out bad", "");
  if (!l.causes.length) out.push("_Nothing learned yet._", "");
  for (const c of l.causes) {
    out.push(`### ${c.title}`, "",
      `- **Seen:** ${c.seen} decision(s), issue \`${c.issue}\`, ${c.confidence} confidence. First ${day(c.firstSeen)}, last ${day(c.lastSeen)}.`,
      `- **What goes wrong:** ${c.whatGoesWrong}`,
      `- **Likely cause:** ${c.likelyCause}`,
      `- **Proposed fix (${c.fix.where}):** ${c.fix.change}`,
      c.stores.length ? `- **Stores:** ${c.stores.slice(0, 12).join(", ")}${c.stores.length > 12 ? ` and ${c.stores.length - 12} more` : ""}` : "",
      c.examples.length ? `- **Examples:** ${c.examples.join(", ")}` : "",
      "");
  }

  out.push("## Store notes for retakes", "", "`npm run retakes` prints these beside each store.", "",
    table(["Store", "What the retake should do", "Why"], l.storeNotes.map((n) => [n.host, n.forRetake, n.note])), "");

  out.push("## How the team decides", "",
    l.teamRules.length ? l.teamRules.map((r) => `- ${r.rule} _(seen ${r.seen}${r.examples.length ? `: ${r.examples.join(", ")}` : ""})_`).join("\n") : "_Nothing learned yet._", "");

  out.push("## Types people correct", "",
    table(["Tagger said", "People said", "Seen", "The tagger should be told"], l.taggerFixes.map((t) => [t.from, t.to, t.seen, t.suggestion])), "");

  out.push("## Questions for the team", "", l.questions.length ? l.questions.map((q) => `- ${q}`).join("\n") : "_None._", "");

  out.push("## Numbers", "",
    `- Decisions: ${s.decisions}, ${counts(s.byAction)}. Undone: ${s.undone}. With a comment: ${s.withComment}. AI decisions overturned: ${s.overturnedAi}.`,
    `- Problems by issue: ${counts(s.byIssue)}.`,
    `- By page type: ${counts(s.problemsByPageType)}. By device: ${counts(s.problemsByViewport)}.`,
    `- By how the page was cut: ${counts(s.problemsByStrategy)}.`,
    `- By block type: ${counts(s.problemsBySection)}.`,
    `- Stores with the most problems: ${counts(s.problemsByStore)}.`,
    `- Stores waiting for or given retakes: ${counts(s.retakesByStore)}.`,
    `- Retakes: ${counts(s.retakeOutcomes ?? [])}. Did not work, by issue: ${counts(s.failedRetakesByIssue ?? [])}.`,
    `- Parts marked: ${counts(s.markedParts ?? [])}.`,
    `- Store verdicts: ${counts(s.siteVerdicts ?? [])}. Pages decided in Incoming: ${counts(s.incoming ?? [])}.`,
    `- Type corrections: ${s.typeFixes.length ? s.typeFixes.map(([f, t, n]) => `${f} to ${t} ${n}`).join(", ") : "none"}.`,
    "");

  out.push("## Runs", "", table(["When", "Decisions read", "Model", "Cost"], l.runs.slice(-10).reverse().map((r) => [r.at.slice(0, 16).replace("T", " "), r.decisions, r.model ?? "none (numbers only)", `$${r.usd.toFixed(2)}`])), "");
  return out.filter((line, i, all) => !(line === "" && all[i - 1] === "")).join("\n").trimEnd() + "\n";
}
