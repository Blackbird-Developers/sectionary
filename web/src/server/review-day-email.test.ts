// npm test (web): the email to whoever settles disagreements (lib/review-day-email.ts), no database and nothing sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { settleEmail } from "../lib/review-day-email.ts";

const link = "https://blimp.test/review/day";

test("one store: its name and the way to My day, escaped", () => {
  const e = settleEmail(["Tea & <Co>"], link);
  assert.equal(e.subject, "Two reviews disagree on Tea & <Co>");
  assert.ok(e.html.includes("Tea &amp; &lt;Co&gt;") && !e.html.includes("<Co>"));
  assert.equal(e.html.match(/<a href="([^"]*)"/)?.[1], link);
  assert.equal(e.text.match(/Open My day: (.*)\n$/)?.[1], link);
});

test("several stores come in one email, the long list cut short", () => {
  const e = settleEmail(Array.from({ length: 12 }, (_, i) => `Store ${i + 1}`), link);
  assert.equal(e.subject, "12 stores need you to settle a disagreement");
  assert.ok(e.text.includes("- Store 10") && !e.text.includes("Store 11") && e.text.includes("and 2 more"));
});
