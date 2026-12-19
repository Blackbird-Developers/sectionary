// npm test (web): the order and the counts of the guided review a store opens in from My day (lib/review-wizard.ts). No database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { progressOf, resumeAt, stepsOf, walkOrder, withDone, type WizardPlan } from "../lib/review-wizard.ts";

const block = (id: string, done = false) => ({ id, viewport: "desktop" as const, type: "hero", done });
const page = (type: string, url: string, blocks: ReturnType<typeof block>[]) => ({ url, type, title: null, desktop: null, mobile: null, retake: false, blocks });
const plan = (pages: ReturnType<typeof page>[]): WizardPlan => ({ task: { id: "t", status: "open" }, host: "shop.test", brand: "Shop", pages });

test("pages are walked as a shopper meets them, the home page first", () => {
  const order = walkOrder([{ url: "/b", type: "about" }, { url: "/cart", type: "cart" }, { url: "/a", type: "about" }, { url: "/p", type: "product" }, { url: "/", type: "home" }, { url: "/c", type: "collection" }]);
  assert.deepEqual(order.map((p) => p.url), ["/", "/c", "/p", "/cart", "/a", "/b"]);
});

test("every block is a step, page by page", () => {
  const p = plan([page("home", "/", [block("a"), block("b")]), page("cart", "/cart", []), page("about", "/x", [block("c")])]);
  assert.deepEqual(stepsOf(p), [{ page: 0, block: 0, id: "a" }, { page: 0, block: 1, id: "b" }, { page: 2, block: 0, id: "c" }]);
});

test("progress counts blocks and whole pages", () => {
  const p = plan([page("home", "/", [block("a", true), block("b", true)]), page("product", "/p", [block("c", true), block("d"), block("e")])]);
  assert.deepEqual(progressOf(p), { blocks: 5, blocksDone: 3, pages: 2, pagesDone: 1, percent: 60 });
  assert.equal(progressOf(plan([page("home", "/", [block("a", true), block("b", true), block("c")])])).percent, 66, "never rounded up to done");
  assert.deepEqual(progressOf(plan([page("home", "/", [])])), { blocks: 0, blocksDone: 0, pages: 1, pagesDone: 1, percent: 100 });
});

test("coming back picks up at the first block not yet reviewed, or at the last step", () => {
  const p = plan([page("home", "/", [block("a", true), block("b")]), page("product", "/p", [block("c", true), block("d")])]);
  assert.equal(resumeAt(p), 1);
  assert.equal(resumeAt(withDone(p, "b", true)), 3);
  assert.equal(resumeAt(withDone(withDone(p, "b", true), "d", true)), 4);
  assert.equal(resumeAt(plan([])), 0);
});

test("a decision taken back opens its block again and leaves the rest", () => {
  const p = plan([page("home", "/", [block("a", true), block("b", true)])]);
  const back = withDone(p, "a", false);
  assert.deepEqual(back.pages[0].blocks.map((b) => b.done), [false, true]);
  assert.deepEqual(p.pages[0].blocks.map((b) => b.done), [true, true], "the plan it came from is untouched");
});
