// npm test (web): the emails about deleting an account (lib/account-emails.ts), no database and nothing sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accountDeletedEmail, deleteCodeEmail } from "../lib/account-emails.ts";

test("the delete code email says what it is for, not signing in", () => {
  const email = deleteCodeEmail("042917", 15);
  assert.match(email.subject, /delete your Blimp account: 042917$/);
  for (const body of [email.html, email.text]) {
    assert.ok(body.includes("042917"), "the code, leading zero kept");
    assert.ok(body.includes("Confirm deleting your account"));
    assert.ok(body.includes("15 minutes"));
    assert.ok(!/sign-in code/i.test(body), "never called a sign-in code");
  }
  assert.ok(!email.html.includes("<a "), "no link in the code email: a code only");
});

test("the contact line appears only with an address, escaped", () => {
  assert.ok(!deleteCodeEmail("123456", 15).text.includes("Write to"));
  const html = deleteCodeEmail("123456", 15, `help+"x"@blimp.test`).html;
  assert.ok(html.includes("mailto:help+&quot;x&quot;@blimp.test"));
  assert.ok(!html.includes(`"x"`), "quotes escaped");
});

test("the email after a delete says who did it", () => {
  const self = accountDeletedEmail("self");
  const staff = accountDeletedEmail("staff", "privacy@blimp.test");
  assert.equal(self.subject, "Your Blimp account is deleted");
  assert.ok(self.text.includes("You deleted your Blimp account."));
  assert.ok(staff.text.includes("As you asked, we've deleted your Blimp account."));
  assert.ok(staff.html.includes("we&#39;ve deleted"), "apostrophes escaped in the HTML");
  assert.ok(staff.text.includes("Write to privacy@blimp.test"));
  for (const e of [self, staff]) assert.ok(e.text.includes("signing up with this address starts a fresh account"));
});
