// A denied Watch page is a real 404 that does not name Watch (BLIMP-66). Two things keep it so, and both are easy to
// undo by accident: no loading screen over the Watch pages, and a title that asks who is there first. The staff pages
// (/review/watch) are kept the same way.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const app = resolve(import.meta.dirname, "../app");
const group = join(app, "(watch)");
const files = readdirSync(group, { recursive: true }).map(String);

test("no loading screen applies to the Watch pages", () => {
  assert.equal(existsSync(join(app, "loading.tsx")), false);
  for (const path of ["watch", "review/watch"]) assert.equal(existsSync(join(app, "(app)", path)), false, path);
  assert.deepEqual(files.filter((f) => /(^|[\\/])loading\.(tsx|jsx|ts|js)$/.test(f)), []);
});

test("every Watch page asks who is there before it names itself", () => {
  const pages = files.filter((f) => /(^|[\\/])page\.tsx$/.test(f)), staff = pages.filter((f) => f.startsWith("review"));
  assert.deepEqual([pages.length, staff.length], [6, 2]);
  for (const page of pages) {
    const source = readFileSync(join(group, page), "utf8");
    assert.match(source, staff.includes(page) ? /export const generateMetadata = \(\) => watchReviewTitle\(/ : /export const generateMetadata = \(\) => watchTitle\(/, page);
    assert.doesNotMatch(source, /export const metadata\b/, page);
  }
});
