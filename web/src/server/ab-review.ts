// The A/B tests review at /review/ab (migration 0043), on the app's database. Staff only: the page and the route
// check before calling anything here. What it reads and writes is in server/ab-review-store.ts.
import { hasDatabase } from "@/server/blocks";
import { database } from "@/server/db";
import { abAnswerIn, abReviewListIn, abUndoIn, type AbReviewer } from "@/server/ab-review-store";
import { countsOf, type AbReviewCounts, type AbReviewList } from "@/lib/ab-review";

const EMPTY: AbReviewList = { stores: [], counts: countsOf([]) };

/** Every live test, store by store, with its answer. Sample mode (no database) has none. */
export const abReviewList = (): Promise<AbReviewList> => (hasDatabase() ? abReviewListIn(database()) : Promise.resolve(EMPTY));

/** How many tests each pile holds, for the Review home's tile. */
export const abReviewCounts = async (): Promise<AbReviewCounts> => (await abReviewList()).counts;

export const answerAbTest = (by: AbReviewer, input: Record<string, unknown>) => database().begin((tx) => abAnswerIn(tx, by, input));

export const undoAbAnswer = (by: AbReviewer, id: unknown) => database().begin((tx) => abUndoIn(tx, by, id));
