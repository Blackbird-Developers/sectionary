// The Store shape is a cross-lane contract: it lives in src/contracts.
export type { Store, StoreSet } from "@/contracts/store";

export const INDUSTRY_LABEL: Record<string, string> = {
  "fashion-apparel": "Fashion & apparel",
  "beauty-skincare": "Beauty & skincare",
  "food-drink": "Food & drink",
  "supplements-wellness": "Supplements & wellness",
  "subscription-box": "Subscription box",
  "kids-baby": "Kids & baby",
  pets: "Pets",
  "home-furniture": "Home & furniture",
  "jewellery-watches": "Jewellery & watches",
  "sports-outdoor": "Sports & outdoor",
  "tech-gadgets": "Tech & gadgets",
  "gifts-stationery": "Gifts & stationery",
  other: "Other",
};

export const PLATFORM_LABEL: Record<string, string> = {
  shopify: "Shopify",
  woocommerce: "WooCommerce",
  bigcommerce: "BigCommerce",
  magento: "Magento",
  salesforce: "Salesforce Commerce",
  // The same platform under the name detection gives it now: unlabelled, the Sites grid showed the raw value.
  "salesforce-commerce-cloud": "Salesforce Commerce Cloud",
  prestashop: "PrestaShop",
  shopware: "Shopware",
  "squarespace-commerce": "Squarespace",
  squarespace: "Squarespace",
  "wix-stores": "Wix",
  wix: "Wix",
  webflow: "Webflow",
  framer: "Framer",
  // A store built for itself, on no shop platform. Which framework it is built with is the builders' detail, not the
  // store's (Art, 22 Dec 2026); it is kept where two choices in a list must be told apart (platformChoice).
  nextjs: "Custom Built",
  nuxt: "Custom Built",
  wordpress: "WordPress",
  // Detection found none of the above. A filter value, so it needs a name a person can read.
  unknown: "Other",
};

export const platformLabel = (p: string | null) => (p ? (PLATFORM_LABEL[p] ?? p) : "Other");
/** Platforms that share a label, with what tells them apart. */
const PLATFORM_DETAIL: Record<string, string> = { nextjs: "Next.js", nuxt: "Nuxt" };
/** The label for one choice in a list of platforms: two custom-built choices would otherwise read the same. */
export const platformChoice = (p: string) => (PLATFORM_DETAIL[p] ? `${platformLabel(p)} (${PLATFORM_DETAIL[p]})` : platformLabel(p));
/** Whether the platform and industry say something: "Other" is no platform found, and no industry given. */
export const knownPlatform = (p: string | null) => Boolean(p) && platformLabel(p) !== "Other";
export const knownIndustry = (i: string | null | undefined) => Boolean(i) && i !== "other";
export const industryLabel = (i: string) => INDUSTRY_LABEL[i] ?? i;
export const rankLabel = (r: number | null) => (r == null ? "–" : r.toLocaleString("en-US"));
