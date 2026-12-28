import assert from "node:assert/strict";
import { test } from "node:test";
import { brandName } from "../lib/brand.ts";
import { knownIndustry, knownPlatform, platformChoice, platformLabel } from "../lib/stores.ts";

// The store's own spelling, read from its home page's title (lib/brand.ts brandName).
test("a store's name is spelt as its title spells it", () => {
  const cases: [string, string | null, string][] = [
    ["charlottetilbury", "Shop Luxury Makeup, Skincare & Fragrance | Charlotte Tilbury", "Charlotte Tilbury"],
    ["nike", "Nike. Just Do It. Nike IE", "Nike"],
    ["barnesandnoble", "Online Bookstore: Books, NOOK ebooks, Music, Movies & Toys | Barnes & Noble®", "Barnes & Noble"],
    ["bang-olufsen", "Bang & Olufsen - High-end Headphones, Speakers, and Televisions", "Bang & Olufsen"],
    ["c-and-a", "Fashion and clothing to feel good | C&A", "C&A"],
    ["jbhifi", "JB Hi-Fi - Australia's Largest Home Entertainment Retailer", "JB Hi-Fi"],
    ["jcrew", "J.Crew: Clothes, Shoes & Accessories For Women, Men & Kids", "J.Crew"],
    ["stanley1913", "Stanley 1913 Drinkware & Gear | Bottles, Tumblers, Growlers & More", "Stanley 1913"],
    ["arcteryx", "Outdoor Clothing, Technical Outerwear, & Accessories | Arc'teryx Canada", "Arc'teryx"],
    ["remarkable", "reMarkable: The Paper Tablets for Focused Work | reMarkable", "reMarkable"],
    ["wayfair", "Wayfair.com - Online Home Store for Furniture, Decor, Outdoors & More", "Wayfair"],
    ["myzoobox", "My ZOO Box", "My ZOO Box"],
    ["dji", "DJI Store - Drones, Cameras, Gimbals and Power Stations (United States)", "DJI"],
    ["penny-arcade", "Penny Arcade Store", "Penny Arcade"],
  ];
  for (const [brand, title, name] of cases) assert.equal(brandName(brand, title), name, brand);
});

test("brackets, quotes and dividers around a name are not part of it", () => {
  assert.equal(brandName("nike", "Shoes and apparel (Nike)"), "Nike");
  assert.equal(brandName("nike", '"Nike" \u2013 Just Do It'), "Nike");
  assert.equal(brandName("nike", "Nike| Just Do It"), "Nike");
  assert.equal(brandName("nike", "\u201cNike\u201d shoes"), "Nike");
});

test("a spelling with no capital letter is not taken as the name", () => {
  assert.equal(brandName("on", "Running shoes built on Swiss engineering | On"), "On");
  assert.equal(brandName("allbirds", "allbirds.com | Sustainable shoes"), "Allbirds");
  assert.equal(brandName("maurices", "Women's Fashion | Denim, Accessories, Plus Size & More | maurices"), "Maurices");
  // One capital anywhere is the store's own spelling.
  assert.equal(brandName("remarkable", "reMarkable: The Paper Tablets for Focused Work"), "reMarkable");
});

test("a title that never spells the name leaves the label, with a capital", () => {
  assert.equal(brandName("anker", null), "Anker");
  assert.equal(brandName("onepeloton", "Peloton: Innovative exercise equipment and personalized workout plans"), "Onepeloton");
  assert.equal(brandName("veja-store", "VEJA – Site officiel | Sneakers Homme, Femme et Enfant | VEJA"), "Veja Store");
  // Not across a divider, and never from part of the label: "Yoga" is not the store.
  assert.equal(brandName("patchplants", "Patch: Plants Made Easy | Delivered to Your Door"), "Patchplants");
  assert.equal(brandName("aloyoga", "ALO | Yoga leggings, clothes, and accessories for studio to street"), "Aloyoga");
});

test("a name already written, or a host standing in for one, is left alone", () => {
  assert.equal(brandName("My ZOO Box", "anything"), "My ZOO Box");
  assert.equal(brandName("nike.com", "Nike. Just Do It."), "nike.com");
  assert.equal(brandName("", null), "");
});

test("a custom-built store is named so, and the framework only where two choices must differ", () => {
  assert.equal(platformLabel("nextjs"), "Custom Built");
  assert.equal(platformLabel("nuxt"), "Custom Built");
  assert.equal(platformChoice("nextjs"), "Custom Built (Next.js)");
  assert.equal(platformChoice("nuxt"), "Custom Built (Nuxt)");
  assert.equal(platformChoice("shopify"), "Shopify");
  assert.deepEqual([knownPlatform("shopify"), knownPlatform("unknown"), knownPlatform(null)], [true, false, false]);
  assert.deepEqual([knownIndustry("pets"), knownIndustry("other"), knownIndustry(null)], [true, false, false]);
});
