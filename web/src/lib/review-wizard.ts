// The guided review a store opens in from My day: what its screen and its server share, the order it walks in, and its call.
// The walk is worked out from how the store stands (which blocks this person has reviewed), so coming back picks it up
// where it was left, on any computer, with nothing kept on the side.

import type { DayTaskStatus } from "./review-day.ts";

export type WizardBlock = {
  id: string;
  viewport: "desktop" | "mobile";
  /** Its section type, as the review panel names it. */
  type: string;
  /** This person has reviewed it since the task was given (kept, hidden, sent for a retake, or its type corrected). */
  done: boolean;
};

export type WizardPage = {
  url: string;
  type: string;
  /** What the page is when its type does not say (lib/page-names.ts). */
  name?: string;
  title: string | null;
  desktop: string | null;
  mobile: string | null;
  /** It already waits for the crawler: asking again would be refused. */
  retake: boolean;
  /** Its blocks that can show on the wall, and those this person took off it in this review: web first, top to bottom. */
  blocks: WizardBlock[];
};

export type WizardPlan = {
  task: { id: string; status: DayTaskStatus };
  host: string;
  brand: string;
  /** In the order a shopper meets them, the home page first. */
  pages: WizardPage[];
};

/** One block of the walk, with where it sits: page and block counted from 0. */
export type WizardStep = { page: number; block: number; id: string };

const PAGE_ORDER = ["home", "collection", "product", "cart"];

/** A store's pages in the order the review walks them: home, collection, product, cart, then the rest by address. */
export function walkOrder<P extends { url: string; type: string }>(pages: readonly P[]): P[] {
  const at = (type: string) => PAGE_ORDER.indexOf(type) + 1 || PAGE_ORDER.length + 1;
  return [...pages].sort((a, b) => at(a.type) - at(b.type) || a.url.localeCompare(b.url));
}

/** Every block of the store, page by page: the steps before the last one, which is about the store as a whole. */
export const stepsOf = (plan: Pick<WizardPlan, "pages">): WizardStep[] =>
  plan.pages.flatMap((p, page) => p.blocks.map((b, block) => ({ page, block, id: b.id })));

/** How far through the store the review is. A page is done when every block of it is; one with no blocks has nothing to do. */
export function progressOf(plan: Pick<WizardPlan, "pages">): { blocks: number; blocksDone: number; pages: number; pagesDone: number; percent: number } {
  const blocks = plan.pages.reduce((n, p) => n + p.blocks.length, 0);
  const blocksDone = plan.pages.reduce((n, p) => n + p.blocks.filter((b) => b.done).length, 0);
  return {
    blocks, blocksDone, pages: plan.pages.length, pagesDone: plan.pages.filter((p) => p.blocks.every((b) => b.done)).length,
    percent: blocks ? Math.floor((blocksDone / blocks) * 100) : 100,
  };
}

/** Where to pick the review up: the first block not yet reviewed, or the last step (the number of blocks) when all are. */
export function resumeAt(plan: Pick<WizardPlan, "pages">): number {
  const steps = stepsOf(plan);
  const at = steps.findIndex((s) => !plan.pages[s.page].blocks[s.block].done);
  return at < 0 ? steps.length : at;
}

/** The plan with one block marked reviewed, or not (a decision taken back). */
export const withDone = (plan: WizardPlan, blockId: string, done: boolean): WizardPlan =>
  ({ ...plan, pages: plan.pages.map((p) => (p.blocks.some((b) => b.id === blockId) ? { ...p, blocks: p.blocks.map((b) => (b.id === blockId ? { ...b, done } : b)) } : p)) });

export async function loadWizard(taskId: string): Promise<WizardPlan> {
  const res = await fetch(`/api/reviews/day/wizard?task=${encodeURIComponent(taskId)}`, { cache: "no-store" });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 404 ? "This review is not on your list." : (answer.error ?? `The server answered ${res.status}.`));
  return answer as WizardPlan;
}
