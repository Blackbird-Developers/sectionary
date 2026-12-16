// npm test (web): what a page is called (lib/page-names.ts). No database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isPageName, nameFromAddress, nameOf, PAGE_NAMES, PAGE_TYPE_LABEL, pageLabel, asPage, asPageInWords, whyLeftOut } from "../lib/page-names.ts";
import { PAGE_TYPES } from "./mcp/shape.ts";

const at = (url: string, title: string | null = null, type = "other") => nameFromAddress({ url: `https://${url}`, type, title });

test("the address says it: the pages of ouraring.com, by name", () => {
  assert.equal(at("ouraring.com/about-us"), "about");
  assert.equal(at("ouraring.com/why-oura"), "about");
  assert.equal(at("ouraring.com/how-it-works"), "how-it-works");
  assert.equal(at("remarkable.com/why-choose-remarkable"), "about");
  assert.equal(at("nike.com/ie/retail", "Find Your Nearest Store. Nike IE"), null);
  assert.equal(at("nike.com/ie/retail", "Find a Nike Store Near You | Nike IE"), "stores");
  assert.equal(at("a.com/pages/find-your-perfect-shade"), "quiz");
  assert.equal(at("a.com/pages/find-your-size"), "size-guide");
  assert.equal(at("ouraring.com/sizing"), "size-guide");
  assert.equal(at("ouraring.com/leadership"), "team");
  assert.equal(at("ouraring.com/clinical-and-science-experts"), "team");
  assert.equal(at("ouraring.com/declarations-of-conformity"), "legal");
  assert.equal(at("ouraring.com/intellectual-property-notice"), "legal");
  assert.equal(at("ouraring.com/trust-center"), "legal");
  assert.equal(at("ouraring.com/developer"), "partners");
  // Only the page itself says what these are.
  assert.equal(at("ouraring.com/health-radar", "Oura Ring - Health Radar"), null);
  assert.equal(at("ouraring.com/heart-rate-monitoring", "Oura Ring FSA/HSA Info"), null);
});

test("Shopify's pages, a language in front, a folder that speaks for what is under it", () => {
  const page = (url: string, title: string | null = null) => at(url, title, "page");
  assert.equal(page("mudwtr.com/pages/rise-2-offer"), "landing");
  assert.equal(page("a.com/pages/7-reasons-to-switch"), "landing");
  assert.equal(page("a.com/pages/black-friday-2026"), "landing");
  assert.equal(page("a.com/pages/skin-quiz"), "quiz");
  assert.equal(page("a.com/pages/refer-a-friend"), "rewards");
  assert.equal(page("a.com/pages/shipping-and-returns"), "faq");
  assert.equal(page("a.com/pages/refund-policy"), "legal");
  assert.equal(page("a.com/en-gb/pages/our-story"), "about");
  assert.equal(page("a.com/pages/size-chart"), "size-guide");
  assert.equal(page("a.com/pages/us-vs-them"), "compare");
  assert.equal(at("a.com/lp/summer"), "landing");
  assert.equal(at("a.com/legal/summer"), "legal");
  assert.equal(at("a.com/about/team"), "team");
  assert.equal(at("a.com/help/anything"), "faq");
});

test("the title says it when the address does not", () => {
  assert.equal(at("myzoobox.com/pages/cub-plan", "Cub Club Plans & Pricing | My ZOO Box Ages 3–5", "page"), "subscription");
  assert.equal(at("a.com/pages/x1", "About Us – A Brand", "page"), "about");
  assert.equal(at("a.com/pages/x1", "Our best summer yet | A Brand", "page"), null);
});

test("a word that only looks like it names nothing", () => {
  for (const url of ["a.com/pages/cookies", "a.com/pages/learn-about-magnesium", "a.com/pages/why-sleep-matters", "a.com/pages/floor-plan", "a.com/pages/patent-leather", "a.com/pages/contact-lenses",
    "a.com/pages/team-kits", "a.com/pages/the-edit", "a.com/pages/technology-accessories", "a.com/pages/pressed-juice", "a.com/pages/beef"]) assert.equal(at(url, null, "page"), null, url);
});

test("a page whose type says what it is has no name of its own", () => {
  assert.equal(at("a.com/products/about-us", null, "product"), null);
  assert.equal(at("not a url"), null);
});

test("a person's name wins, then the address, then Claude's; 'other' from Claude says nothing", () => {
  const about = { url: "https://a.com/about-us", type: "other" }, odd = { url: "https://a.com/heart-rate", type: "other" };
  assert.deepEqual(nameOf(about, { name: "landing", source: "person" }), { name: "landing", source: "person" });
  assert.deepEqual(nameOf(about, { name: "landing", source: "ai" }), { name: "about", source: "address" });
  assert.deepEqual(nameOf(odd, { name: "product", source: "ai" }), { name: "product", source: "ai" });
  assert.equal(nameOf(odd, { name: "other", source: "ai" }), null);
  assert.deepEqual(nameOf(odd, { name: "other", source: "person" }), { name: "other", source: "person" });
  assert.equal(nameOf(odd, { name: "no-such-name", source: "person" }), null);
  assert.equal(nameOf(odd, null), null);
  // A collection a person calls a landing page; Claude never renames one.
  assert.deepEqual(nameOf({ url: "https://a.com/collections/x", type: "collection" }, { name: "landing", source: "person" }), { name: "landing", source: "person" });
  assert.equal(nameOf({ url: "https://a.com/collections/x", type: "collection" }, { name: "landing", source: "ai" }), null);
});

test("labels, and the pages that start unticked", () => {
  assert.equal(pageLabel({ type: "other", name: "about" }), "About us");
  assert.equal(pageLabel({ type: "other" }), "Other");
  assert.equal(pageLabel({ type: "collection", name: null }), "Collection");
  assert.equal(pageLabel({ type: "collection-list" }), "Shop", "/store of ouraring.com read \"collection-list\" on its card");
  assert.equal(asPage({ type: "collection-list" }), "Shop page");
  for (const type of PAGE_TYPES) assert.ok(PAGE_TYPE_LABEL[type], `the type ${type} has a name`);
  assert.equal(pageLabel({ type: "wishlist" }), "wishlist", "a type nobody named yet");
  assert.equal(asPage({ type: "page", name: "landing" }), "Landing page");
  assert.equal(asPage({ type: "other", name: "about" }), "About us page");
  assert.equal(asPageInWords({ type: "other", name: "faq" }), "help and FAQ page");
  assert.equal(whyLeftOut("legal"), "Legal notice");
  assert.equal(whyLeftOut("team"), "Company page");
  assert.equal(whyLeftOut("about"), null);
  assert.equal(whyLeftOut(null), null);
  assert.ok(Object.keys(PAGE_NAMES).every((n) => isPageName(n) && /^[a-z][a-z-]{1,30}$/.test(n)));
  assert.ok(!isPageName("toString"));
});
