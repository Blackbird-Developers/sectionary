// npm test: a store's name from its address (web/src/lib/brand.ts) and the fix for names already stored (fix-brands.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { brandOf, domainLabels } from "../../web/src/lib/brand.ts";
import { brandFixes } from "./fix-brands.js";

test("a store on a subdomain is named after its domain, not the subdomain", () => {
  assert.equal(brandOf("store.duolingo.com", ["Duolingo Store"]), "duolingo");
  assert.equal(brandOf("store-usa.arduino.cc"), "arduino");
  assert.equal(brandOf("us.boden.com", ["Boden Clothing for Women and Children | Boden USA"]), "boden");
  assert.equal(brandOf("shop.penguin.co.uk"), "penguin");
  assert.equal(brandOf("eur.farer.com"), "farer");
  assert.equal(brandOf("onlinedoctor.lloydspharmacy.com", ["NHS Experienced Clinicians | LloydsPharmacy Online Doctor UK"]), "lloydspharmacy");
});

test("a host without a subdomain keeps the name it always had", () => {
  assert.equal(brandOf("allbirds.com"), "allbirds");
  assert.equal(brandOf("www.gymshark.com"), "gymshark");
  assert.equal(brandOf("cultbeauty.co.uk"), "cultbeauty");
  assert.equal(brandOf("jbhifi.com.au"), "jbhifi");
  assert.equal(brandOf("stance.eu.com"), "stance");
  assert.deepEqual(domainLabels("shop.met-helmets.com"), ["shop", "met-helmets"]);
});

test("a subdomain that is a brand of its own, as its page title says, keeps its name", () => {
  assert.equal(brandOf("athleta.gap.com", ["Shop Athleta for Women's Yoga Clothing"]), "athleta");
  assert.equal(brandOf("bananarepublic.gap.com", ["Banana Republic | Timeless Style"]), "bananarepublic");
  // Without a title to say so, the domain is the safer guess.
  assert.equal(brandOf("athleta.gap.com"), "gap");
  // A generic subdomain never wins, even when the title says "Store".
  assert.equal(brandOf("store.penny-arcade.com", ["Penny Arcade Store"]), "penny-arcade");
});

test("the backfill renames only names the importer made", () => {
  const fixes = brandFixes([
    { id: "1", host: "store.duolingo.com", brand: "store", titles: ["Duolingo Store"] },
    { id: "2", host: "us.boden.com", brand: "Boden", titles: [] }, // typed in by hand
    { id: "3", host: "allbirds.com", brand: "allbirds", titles: [] }, // already right
    { id: "4", host: "shop.ecobee.com", brand: null, titles: [] },
    { id: "5", host: "athleta.gap.com", brand: "athleta", titles: ["Shop Athleta"] },
    { id: "6", host: "athleta.gap.com", brand: "athleta", titles: [] }, // no title: may be a brand of its own, kept
    { id: "7", host: "onlinedoctor.lloydspharmacy.com", brand: "onlinedoctor", titles: [null, "LloydsPharmacy Online Doctor"] },
  ]);
  assert.deepEqual(fixes.map((f) => [f.host, f.to]), [["store.duolingo.com", "duolingo"], ["shop.ecobee.com", "ecobee"], ["onlinedoctor.lloydspharmacy.com", "lloydspharmacy"]]);
});
