// npm test (web): the rules the removal form, the confirm page and the emails share (lib/removal.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { emailMatchesHost, hostKey, isEmail, parseOtherDomains, removalReceivedEmail, robotsHasLine, robotsLine, storeHost } from "../lib/removal.ts";

test("hostKey matches host_key() in migration 0047", () => {
  assert.equal(hostKey("https://WWW.Anker.com/products/a?b=1"), "anker.com");
  assert.equal(hostKey(" anker.com. "), "anker.com");
  assert.equal(hostKey("anker.com:443"), "anker.com");
  assert.equal(hostKey("http://shop.anker.com#top"), "shop.anker.com");
  assert.equal(hostKey(""), "");
});

test("storeHost takes what people paste and refuses what is not a domain", () => {
  assert.equal(storeHost("https://www.yourstore.com/collections/all"), "yourstore.com");
  assert.equal(storeHost("yourstore.co.uk"), "yourstore.co.uk");
  assert.equal(storeHost("xn--bcher-kva.example"), "xn--bcher-kva.example");
  for (const bad of ["", "yourstore", "your store.com", "localhost", "-bad.com", "a.b", "<script>.com", "1.2.3.4"]) assert.equal(storeHost(bad), null, bad);
});

test("parseOtherDomains splits, dedupes, drops the store's own and reports the rest", () => {
  assert.deepEqual(parseOtherDomains("yourstore.co.uk, yourstore.de\nyourstore.com https://www.yourstore.de/", "yourstore.com"),
    { hosts: ["yourstore.co.uk", "yourstore.de"], bad: [] });
  assert.deepEqual(parseOtherDomains("ok.com nope", "x.com"), { hosts: ["ok.com"], bad: ["nope"] });
  assert.deepEqual(parseOtherDomains("  ", "x.com"), { hosts: [], bad: [] });
});

test("an address speaks for a store at its own domain, a parent or a child of it, and nowhere else", () => {
  assert.equal(emailMatchesHost("owner@anker.com", "anker.com"), true);
  assert.equal(emailMatchesHost("Owner@Anker.com", "www.anker.com"), true);
  assert.equal(emailMatchesHost("owner@anker.com", "shop.anker.com"), true);
  assert.equal(emailMatchesHost("owner@eu.anker.com", "anker.com"), true);
  assert.equal(emailMatchesHost("owner@notanker.com", "anker.com"), false);
  assert.equal(emailMatchesHost("owner@gmail.com", "anker.com"), false);
  assert.equal(emailMatchesHost("owner@com", "anker.com"), false);
  assert.equal(isEmail("owner@anker.com"), true);
  assert.equal(isEmail("owner@anker"), false);
});

test("the robots.txt line is found anywhere in the file, in any case", () => {
  const line = robotsLine("a1b2c3d4e5f6");
  assert.equal(line, "# blimp-removal: a1b2c3d4e5f6");
  assert.equal(robotsHasLine(`User-agent: *\r\nDisallow: /cart\n  # BLIMP-REMOVAL: A1B2C3D4E5F6  \n`, "a1b2c3d4e5f6"), true);
  assert.equal(robotsHasLine("User-agent: *\n# blimp-removal: other", "a1b2c3d4e5f6"), false);
});

test("the reply names the stores, links the confirm page, and gives the robots.txt line only when it is needed", () => {
  const robots = [{ host: "yourstore.com", line: robotsLine("abc") }, { host: "yourstore.de", line: robotsLine("def") }];
  const url = "https://getblimp.ai/bot/confirm?s=1&t=x";
  const other = removalReceivedEmail({ hosts: ["yourstore.com", "yourstore.de"], scope: "store", confirmUrl: url, matches: false, robots, contact: "hello@getblimp.ai" });
  assert.equal(other.subject, "We received your request to remove yourstore.com and yourstore.de from Blimp");
  assert.match(other.text, /already hidden from Blimp/);
  assert.ok(other.text.includes(url) && other.html.includes(url.replace(/&/g, "&amp;")));
  assert.ok(other.text.includes("# blimp-removal: abc") && other.text.includes("# blimp-removal: def"));
  assert.match(other.text, /backups keep a copy until they expire/);
  assert.match(other.text, /hello@getblimp\.ai/);

  const own = removalReceivedEmail({ hosts: ["yourstore.com"], scope: "store", confirmUrl: url, matches: true, robots: robots.slice(0, 1), contact: null });
  assert.match(own.text, /confirming is all we need/);
  assert.ok(!own.text.includes("blimp-removal"));

  const ab = removalReceivedEmail({ hosts: ["yourstore.com"], scope: "ab", confirmUrl: url, matches: true, robots: robots.slice(0, 1), contact: null });
  assert.match(ab.subject, /A\/B tests on yourstore\.com/);
  assert.match(ab.text, /stopped recording A\/B tests/);
  assert.ok(!ab.text.includes("already hidden"));

  const hostile = removalReceivedEmail({ hosts: ["a.com"], scope: "store", confirmUrl: `${url}"><script>`, matches: false, robots: [{ host: "a.com", line: "<b>" }], contact: null });
  assert.ok(!hostile.html.includes("<script>") && !hostile.html.includes("<b>"));
});
