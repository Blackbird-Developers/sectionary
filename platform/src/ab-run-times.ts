// How long a run of "Can picture" answers takes (ab-run.ts), for the time left the review shows. Measured on the asked
// run of 13 Dec 2026: 1.7 to 5.5 minutes a page, as each version is opened at both widths. A store's pages go one after
// another, two stores at a time.

/** In seconds: the task's start, the store's tests read, a page, the pictures uploaded, and the import. */
export const AB_ESTIMATE = { startSeconds: 60, passSeconds: 30, pageSeconds: 270, finishSeconds: 50, importSeconds: 80, parallel: 2 } as const;

/** From the run's start to the end, for these stores' pages: the store with the most decides, or all of them two at a time. */
export function pictureSeconds(pagesPerStore: readonly number[]): number {
  const total = pagesPerStore.reduce((n, x) => n + x, 0);
  const longest = Math.max(1, ...pagesPerStore, Math.ceil(total / AB_ESTIMATE.parallel));
  return AB_ESTIMATE.passSeconds + AB_ESTIMATE.pageSeconds * longest + AB_ESTIMATE.finishSeconds + AB_ESTIMATE.importSeconds;
}
