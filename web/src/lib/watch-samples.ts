// Competitor Watch (W04): made-up examples, tests and histories, to design the brief before W18 serves real ones.
// Every store and date here is invented (".example" addresses). None of it reaches a customer: watchSamplesOn() is false
// in a production build whatever the switch says, and the pages that read this module ask it first. W19 replaces it.
//
// The shapes are W04's proposal for the example fields W18 supplies: a dated example from another category, the shopper
// decision it shares with the change, its limit, and one test to try or a reason to pass.

import type { WatchFinding, WatchFindingKind } from "../contracts/api.ts";
import type { WatchHistory } from "./watch-history.ts";

/** WATCH_SAMPLES=on, and never in a production build. */
export const watchSamplesOn = (env: Record<string, string | undefined> = process.env) => env.WATCH_SAMPLES === "on" && env.NODE_ENV !== "production";

/** A dated change seen at a store in another category. */
export type WatchExample = {
  id: string;
  brand: string;
  category: string;
  /** When the example's page was seen. */
  seenAt: string;
  /** Null when the example's store had no earlier check: what it used, not what it changed. */
  before: string | null;
  after: string;
  /** The shopper decision it shares with the change in the brief. */
  decision: string;
  /** What it can't tell the reader. */
  limit: string;
  source: string;
  /** Set when the example was withdrawn after it was shown: its words go, the date stays. */
  withdrawnAt: string | null;
};

/** One test the reader could run on their own store. */
export type WatchExperiment = {
  id: string;
  title: string;
  change: string;
  keep: string;
  metric: string;
  downside: string;
  /** When the reader should not run it. */
  skipIf: string | null;
};

/** What the brief offers beside a change: an example and a test, or a reason to pass. */
export type WatchIdea = { example: WatchExample | null; experiment: WatchExperiment | null; pass: string | null };

const LIMIT = "We saw the page, not the store's sales. It may have changed other things at the same time.";

const EXAMPLES: Partial<Record<WatchFindingKind, WatchExample>> = {
  offer: {
    id: "sample-pawplan-offer", brand: "Pawplan (made up)", category: "Dog food subscription", seenAt: "2026-12-08T09:16:00.000Z",
    before: null, after: "Dinner, sorted by breed",
    decision: "Whether a plan feels made for them, not only cheaper.", limit: LIMIT,
    source: "https://pawplan.example/", withdrawnAt: null,
  },
  headline: {
    id: "sample-rootstock-headline", brand: "Rootstock", category: "Plant care kits", seenAt: "2026-11-10T10:00:00.000Z",
    before: "Plants made simple", after: "A plant box you can skip or cancel any time",
    decision: "Whether signing up feels easy to undo.", limit: LIMIT,
    source: "https://rootstock.example/", withdrawnAt: null,
  },
  button: {
    id: "sample-mealmark-button", brand: "Mealmark", category: "Meal kits", seenAt: "2026-11-17T10:00:00.000Z",
    before: "Get started", after: "See this week's menu",
    decision: "Whether to look before committing to a plan.", limit: LIMIT,
    source: "https://mealmark.example/", withdrawnAt: null,
  },
};

const EXPERIMENTS: Partial<Record<WatchFindingKind, WatchExperiment>> = {
  offer: {
    id: "sample-test-matched-taste", title: "Test \u201cCoffee matched to your taste\u201d",
    change: "Your hero headline, to \u201cCoffee matched to your taste\u201d.",
    keep: "Your discount, as it is now, and your prices, plans and checkout.", metric: "Paid subscriptions per 100 visitors.",
    downside: "Shoppers comparing discounts may still choose the bigger one.",
    skipIf: "Your store does not match coffee to taste.",
  },
  headline: {
    id: "sample-test-easy-exit", title: "Test naming the easy exit in your headline",
    change: "The hero headline, saying that a plan can be skipped or cancelled any time.",
    keep: "The offer, the button, the images and the price.", metric: "Paid subscriptions started per visitor.",
    downside: "Leading with cancelling can make some shoppers think about leaving before they start.",
    skipIf: null,
  },
  button: {
    id: "sample-test-look-first", title: "Test a button that lets shoppers look first",
    change: "The hero button's words, from a commitment to a look at what they would get.",
    keep: "Where the button goes, the headline and the offer.", metric: "Paid subscriptions started per visitor.",
    downside: "One more step before the plan picker can lose shoppers who were ready to buy.",
    skipIf: null,
  },
};

const NO_MATCH = "We have no checked example for this kind of change yet, so we wouldn't suggest a test. Passing is a fine answer.";

/** The made-up example and test for a change, by its kind. */
export function sampleIdea(kind: WatchFindingKind): WatchIdea {
  const example = EXAMPLES[kind] ?? null, experiment = EXPERIMENTS[kind] ?? null;
  return { example, experiment, pass: experiment ? null : NO_MATCH };
}

/** Ideas for every change in a set of findings, by finding id. */
export const sampleIdeas = (findings: Pick<WatchFinding, "id" | "kind">[]): Record<string, WatchIdea> =>
  Object.fromEntries(findings.map((f) => [f.id, sampleIdea(f.kind)]));

// The state gallery (/watch/samples): one made-up store, Larkbox, through every kind of week, including a month with a
// week nobody checked, a change withdrawn after it was published, a can't-compare week a person approved as the new
// starting point (another view) and one that never is (an empty page), so the last good check stays on 8 Dec.
const at = (day: string) => `${day}T09:10:00.000Z`;
const view = { url: "https://larkbox.example/", market: "IE", viewport: "desktop" as const };
// Two made-up pictures of the made-up page (public/watch-samples), drawn for these samples: static files, not checks.
const BEFORE_SHOT = { url: "/watch-samples/larkbox-before.svg", width: 1440, height: 2400 };
const AFTER_SHOT = { url: "/watch-samples/larkbox-after.svg", width: 1440, height: 2400 };
const finding = (id: string, over: Partial<WatchFinding>): WatchFinding => ({
  id, kind: "headline", before: null, after: null, fact: "", interpretation: null, source: view.url, beforeAt: null, afterAt: at("2026-11-02"), corrected: false, ...over,
});

export const SAMPLE_HISTORY: WatchHistory = {
  profileId: "sample-larkbox", host: "larkbox.example", brand: "Larkbox (made up)", view, status: "checked-weekly", lastGood: at("2026-12-08"),
  weeks: [
    { week: "2026-12-21", state: "unsure", shot: null, beforeShot: null, checkedAt: at("2026-12-22"), lastGood: at("2026-12-08"), gap: false, restart: false, findings: [], withdrawn: 0,
      note: "Checked, but we can't compare it fairly with the week before. We could not read enough of the page. The last good check stays on 8 Dec 2026." },
    { week: "2026-12-14", state: "pending", shot: null, beforeShot: null, checkedAt: at("2026-12-15"), lastGood: at("2026-12-08"), gap: false, restart: false, findings: [], withdrawn: 0,
      note: "Checked, and waiting for a person to review it. The last check that worked was on 8 Dec 2026." },
    { week: "2026-12-07", state: "unsure", shot: null, beforeShot: null, checkedAt: at("2026-12-08"), lastGood: at("2026-11-24"), gap: false, restart: true, findings: [], withdrawn: 0,
      note: "Checked, and a person approved it as the new starting point. The page was looked at in another way than last time. Later weeks are compared with this one." },
    { week: "2026-11-30", state: "missed", shot: null, beforeShot: null, checkedAt: null, lastGood: at("2026-11-24"), gap: false, restart: false, findings: [], withdrawn: 0,
      note: "The check did not work. The store did not let us open the page. The last check that worked was on 24 Nov 2026." },
    { week: "2026-11-23", state: "quiet", shot: AFTER_SHOT, beforeShot: null, checkedAt: at("2026-11-24"), lastGood: at("2026-11-10"), gap: false, restart: false, findings: [], withdrawn: 1,
      note: "Checked. A change shown here before was withdrawn after review, and nothing else material changed." },
    { week: "2026-11-16", state: "missed", shot: null, beforeShot: null, checkedAt: null, lastGood: at("2026-11-10"), gap: true, restart: false, findings: [], withdrawn: 0,
      note: "No check was made this week. The last check that worked was on 10 Nov 2026." },
    { week: "2026-11-09", state: "changed", shot: AFTER_SHOT, beforeShot: BEFORE_SHOT, checkedAt: at("2026-11-10"), lastGood: at("2026-11-03"), gap: false, restart: false, withdrawn: 0,
      note: "2 changes a person checked.",
      findings: [finding("sample-larkbox-headline", {
        before: "Birdseed, delivered", after: "Birdseed every month, skip any time", fact: "The main headline changed.",
        interpretation: "Naming the skip may make a monthly plan feel easier to start.", beforeAt: at("2026-11-03"), afterAt: at("2026-11-10"),
        beforeBox: { top: 80, height: 600 }, afterBox: { top: 80, height: 600 },
      }), finding("sample-larkbox-skip", {
        kind: "section-added", before: null, after: "Going away? Skip a month in two taps. No fees.", fact: "A new band about skipping a month appeared above the plans.",
        interpretation: "It answers a worry right before the price is shown.", beforeAt: at("2026-11-03"), afterAt: at("2026-11-10"),
        beforeBox: null, afterBox: { top: 1280, height: 130 },
      })] },
    { week: "2026-11-02", state: "baseline", shot: BEFORE_SHOT, beforeShot: null, checkedAt: at("2026-11-03"), lastGood: null, gap: false, restart: false, findings: [], withdrawn: 0,
      note: "First check. Later weeks are compared with this one." },
  ],
};

/** An example withdrawn after it was shown, for the gallery. */
export const SAMPLE_WITHDRAWN: WatchIdea = {
  example: { ...EXAMPLES.headline!, id: "sample-withdrawn", withdrawnAt: "2026-12-10T12:00:00.000Z" },
  experiment: null,
  pass: "The example we showed here was withdrawn, so there is no test to suggest for this change.",
};
