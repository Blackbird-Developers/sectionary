// The Review area as a process (components/review-frame.tsx). The Review home picks what to review: Blocks, Sites,
// Rate design or My reviews. Blocks is worked in four steps, each its own screen, and every decision says which
// step it sends a page or block to:
//
//   1 Incoming    new captures wait for approval              /review/incoming
//   2 Fix blocks  live blocks someone flagged, or the AI was unsure of     /review/blocks
//   3 Retakes     pages being captured again in AWS, and those that need a person     /review/retakes
//   4 Learned     what the learner and Blimp's model take from the decisions     /review/lessons, /review/model
//
// Only words and arithmetic here, so `npm test` checks them without a database or a browser.

export type ReviewArea = "blocks" | "sites" | "ab" | "design" | "mine";
export type BlockStep = "incoming" | "blocks" | "retakes" | "learned";

export const AREAS: Record<ReviewArea, { title: string; about: string; tile: string; href: string }> = {
  blocks: {
    title: "Blocks",
    about: "Every new capture goes through these 4 steps.",
    tile: "New captures, flagged blocks and retakes, in 4 steps: Incoming, Fix blocks, Retakes, Learned.",
    href: "/review/incoming",
  },
  sites: { title: "Sites", about: "Whole stores, one at a time.", tile: "Whole stores: is a store worth having, and was it captured right.", href: "/review/sites" },
  ab: {
    title: "A/B tests",
    about: "Every live A/B test of our stores: see each version, then say whether it can be pictured and where.",
    tile: "Every live A/B test: see each version, and say whether we can picture it and where.",
    href: "/review/ab",
  },
  design: { title: "Rate design", about: "How good each store’s design is.", tile: "How good each store’s design is, from 1 Weak to 4 Exceptional.", href: "/review/design" },
  mine: { title: "My reviews", about: "Everything you decided, newest first.", tile: "Everything you decided, newest first, and what happened to it.", href: "/review/mine" },
};
export const AREA_ORDER: readonly ReviewArea[] = ["blocks", "sites", "ab", "design", "mine"];

/** Where a decision in a step sends what was decided. */
export type Flow = { what: string; goes: string };

export const STEPS: Record<BlockStep, { num: 1 | 2 | 3 | 4; name: string; title: string; about: string; flows: Flow[]; href: string }> = {
  incoming: {
    num: 1, name: "Incoming", title: "Check new captures", href: "/review/incoming",
    about: "Every page the crawler captures waits here until someone approves it. Users see nothing new before that. Pages back from a retake come first.",
    flows: [{ what: "Approve", goes: "Live on the wall" }, { what: "Retake", goes: "Step 3" }, { what: "Reject", goes: "Never shown" }],
  },
  blocks: {
    num: 2, name: "Fix blocks", title: "Flagged live blocks", href: "/review/blocks",
    about: "Live blocks someone flagged on the wall, that a capture rule suspects, or that the AI review was unsure of.",
    flows: [
      { what: "Hide", goes: "Off the wall" }, { what: "Hide as Blank, Whole page or Cut", goes: "Also step 3" }, { what: "Keep", goes: "Stays" },
      { what: "Retake page", goes: "Step 3" }, { what: "Correct type", goes: "Fixed now" },
    ],
  },
  retakes: {
    num: 3, name: "Retakes", title: "Pages being captured again", href: "/review/retakes",
    about: "Every retake, wherever you pressed it, in one place. It runs in AWS by itself in a few minutes. You only step in when 2 tries did not fix a page.",
    flows: [{ what: "Done", goes: "Back to step 1" }, { what: "Failed twice", goes: "Needs you, here" }],
  },
  learned: {
    num: 4, name: "Learned", title: "What Blimp learns from you", href: "/review/lessons",
    about: "Every decision in steps 1 to 3 ends up here. The learner reads them once a day, and Blimp’s model is trained on the same decisions. Nothing here changes the site by itself: proposed fixes wait for a person.",
    flows: [{ what: "Your decisions", goes: "Read once a day" }, { what: "Proposed fixes", goes: "Wait for a person" }],
  },
};
export const STEP_ORDER: readonly BlockStep[] = ["incoming", "blocks", "retakes", "learned"];

/** A card in the strip or on the Review home: its big number (null when it has none), a line under it, and what to do next. */
export type StepCard = {
  count: number | null; sub: string; next: string;
  /** The next line asks something of you: it reads in the link colour. */
  act: boolean;
  /** Not known yet: the first answer has not come. */
  loading?: boolean;
};

const LOADING: StepCard = { count: null, sub: "", next: "", act: false, loading: true };
const n = (v: number) => v.toLocaleString("en-GB");
export const plural = (count: number, one: string, many: string) => `${n(count)} ${count === 1 ? one : many}`;

/** Whole days since `iso`, the way a person says it. */
export function daysSince(iso: string, now = Date.now()): string {
  const days = Math.floor((now - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "1 day" : `${n(days)} days`;
}

export function incomingCard(s: { waiting: number; problems: number; retaken: number; oldest: string | null } | null, now = Date.now()): StepCard {
  if (!s) return LOADING;
  const sub = s.waiting ? `pages wait${s.oldest ? ` · oldest ${daysSince(s.oldest, now)}` : ""}` : "nothing waits";
  if (s.retaken) return { count: s.waiting, sub, next: `Next: check ${plural(s.retaken, "page", "pages")} back from a retake`, act: true };
  if (s.problems) return { count: s.waiting, sub, next: `Next: ${n(s.problems)} in Problems found`, act: true };
  if (s.waiting) return { count: s.waiting, sub, next: "Next: spot-check, approve the clean ones", act: true };
  return { count: 0, sub, next: "All clear", act: false };
}

export function fixCard(c: { open: number; unsure: number } | null): StepCard {
  if (!c) return LOADING;
  const count = c.open + c.unsure;
  const sub = count ? "live blocks to decide" : "nothing to decide";
  if (c.open) return { count, sub, next: `Next: decide ${n(c.open)} flagged`, act: true };
  if (c.unsure) return { count, sub, next: `Next: ${n(c.unsure)} the AI was unsure of`, act: true };
  return { count, sub, next: "All clear", act: false };
}

/**
 * `running`: retake jobs on their way in AWS now. `waiting`: page retakes still open, the ones that need a person
 * included (each of the others normally has a job running, or about to). `needs`: retakes whose tries ran out.
 */
export function retakesCard(r: { running: number; waiting: number; needs: number } | null): StepCard {
  if (!r) return LOADING;
  const going = Math.max(r.running, r.waiting - r.needs, 0);
  const sub = `${n(r.running)} running in AWS · ${plural(r.needs, "needs", "need")} you`;
  if (r.needs) return { count: going + r.needs, sub, next: `Next: ${r.needs === 1 ? "1 needs you" : `${n(r.needs)} need you`}`, act: true };
  if (going) return { count: going, sub, next: "Nothing to do: it runs by itself", act: false };
  return { count: 0, sub, next: "Nothing running", act: false };
}

export function learnedCard(): StepCard {
  return { count: null, sub: "Lessons and Blimp’s model", next: "Read once a day", act: false };
}

/** The first step that asks something of you: what the Blocks tile on the Review home says. */
export function blocksTile(cards: readonly StepCard[]): StepCard {
  const steps = cards.slice(0, 3);
  if (steps.some((c) => c.loading)) return LOADING;
  const count = steps.reduce((sum, c) => sum + (c.count ?? 0), 0);
  const ask = steps.find((c) => c.act);
  return { count, sub: "", next: ask?.next ?? "All clear", act: Boolean(ask) };
}

export function sitesTile(c: { open: number; retakes: number } | null): StepCard {
  if (!c) return LOADING;
  const count = c.open + c.retakes;
  if (c.open) return { count, sub: "", next: `Next: ${plural(c.open, "flagged store", "flagged stores")}`, act: true };
  if (c.retakes) return { count, sub: "", next: "Nothing to do: the crawler is on it", act: false };
  return { count, sub: "", next: "All clear", act: false };
}

export function designTile(c: { rate: number; second: number; settle: number } | null): StepCard {
  if (!c) return LOADING;
  const count = c.rate + c.second + c.settle;
  if (c.rate) return { count, sub: "", next: `Next: ${n(c.rate)} to rate`, act: true };
  if (c.second + c.settle) return { count, sub: "", next: `Next: ${n(c.second + c.settle)} to settle or second`, act: true };
  return { count, sub: "", next: "All clear", act: false };
}

/** The A/B tests tile: tests nobody has answered yet (skipped ones included). */
export function abTile(c: { open: number; all: number } | null): StepCard {
  if (!c) return LOADING;
  if (c.open) return { count: c.open, sub: "", next: `Next: ${n(c.open)} to decide`, act: true };
  return { count: 0, sub: "", next: c.all ? "All answered" : "No live tests", act: false };
}

export function mineTile(total: number | null): StepCard {
  if (total === null) return LOADING;
  return { count: total, sub: "", next: "Nothing to do here", act: false };
}

/** The old /review?tab= links (Sites popups, the MCP review tools, bookmarks) and where each lives now. */
export function oldTabHref(tab: string | null | undefined): string | null {
  switch (tab) {
    case "queue": case "blocks": return "/review/blocks";
    case "sites": return "/review/sites";
    case "design": return "/review/design";
    case "mine": return "/review/mine";
    default: return null;
  }
}
