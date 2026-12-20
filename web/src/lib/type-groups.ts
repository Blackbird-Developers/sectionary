// The block types in the groups a reviewer picks from: by where on a store a block lives, in the order a shopper
// meets the pages. Only how the picker lists them: the taxonomy itself (server/mcp/taxonomy.ts) is one flat list
// and stays so. src/server/type-groups.test.ts fails when a type is in no group, or in two.
//
// No imports, so node --test can load it as is.

/** `pages`: the page types (pages.type) whose blocks are most often one of these, so the group can go first for them. */
export const TYPE_GROUPS: { name: string; pages: string[]; types: string[] }[] = [
  { name: "On every page", pages: [], types: ["announcement-bar", "header-navigation", "footer", "cart-drawer", "newsletter", "trust-badges"] },
  {
    name: "Home and landing pages", pages: ["home", "page", "other"],
    types: ["hero", "usp-bar", "featured-collection", "category-tiles", "promo-banner", "image-with-text", "text-section", "image-gallery", "video", "features-grid", "how-it-works", "stats", "logo-press-bar", "testimonials", "ugc-gallery", "comparison-table", "pricing", "cta-band", "quiz-finder", "app-download"],
  },
  { name: "Collection and search pages", pages: ["collection", "collection-list", "search"], types: ["collection-grid", "product-card", "filter-sort-bar", "search-results"] },
  {
    name: "Product page", pages: ["product"],
    types: ["product-gallery", "buy-box", "subscription-picker", "bundle-builder", "sticky-add-to-cart", "product-tabs", "ingredients-nutrition", "size-guide", "shipping-returns", "product-reviews", "cross-sell-upsell", "recently-viewed", "gift-card"],
  },
  { name: "Cart and checkout", pages: ["cart", "checkout"], types: ["cart-page", "checkout-step", "order-confirmation"] },
  { name: "Account, help and about", pages: ["account", "blog", "article"], types: ["account", "faq", "contact", "store-locator", "team", "blog-teasers"] },
];
/** Where a type goes when no group names it (one added to the taxonomy and not yet placed here): still offered, last. */
export const UNGROUPED = "Other types";

/**
 * The given types, group by group. With `pageType`, the group of that kind of page goes first and is marked `here`:
 * a block of a product page is most likely a product page type. Every given type comes back exactly once.
 */
export function groupTypes(keys: readonly string[], pageType?: string): { name: string; here: boolean; keys: string[] }[] {
  const given = new Set(keys);
  const groups = TYPE_GROUPS.map((g) => ({ name: g.name, here: pageType !== undefined && g.pages.includes(pageType), keys: g.types.filter((t) => given.has(t)) }));
  const placed = new Set(groups.flatMap((g) => g.keys));
  const rest = keys.filter((k) => !placed.has(k));
  return [...groups.filter((g) => g.here), ...groups.filter((g) => !g.here), { name: UNGROUPED, here: false, keys: rest }].filter((g) => g.keys.length > 0);
}
