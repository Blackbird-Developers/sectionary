// What a page is, in the words a person would use: "About us", "How it works", "Landing page".
//
// pages.type comes from the address alone (pageType in src/capture-page.ts) and knows a shop's own pages: home,
// collection, product, cart. Every other page is "page" (Shopify's /pages/...) or "other". The name says which page
// that is. It changes nothing the type decides: how a page is captured, what it replaces, the wall's Page filter.
//
// A page's name, the first of these that is there:
//   1. a person's    set in Incoming, kept for that page on every later capture (page_names, source 'person');
//   2. the address's or the title's, when one of them says it outright (nameFromAddress). Free, and worked out each
//      time it is read, so a better rule names the pages captured before it too;
//   3. Claude's      for the pages neither says (npm run name-pages, platform/src/name-pages.ts; source 'ai').
// A page of a known type (home, product...) has no name unless a person gave it one: its type says it.
//
// Read by the app, its server and platform/, so no "@/..." imports here.

/** pages.type in words. */
export const PAGE_TYPE_LABEL: Record<string, string> = {
  home: "Home",
  collection: "Collection",
  // /collections, /shop and /store: the way into everything a store sells, not one collection.
  "collection-list": "Shop",
  product: "Product",
  cart: "Cart",
  checkout: "Checkout",
  search: "Search",
  account: "Account",
  page: "Page",
  blog: "Blog",
  article: "Article",
  other: "Other",
};

/** Every name a page can have, in the order they are offered. The first five are types: a product page can sit at an address that does not say so. */
export const PAGE_NAMES = {
  home: "Home",
  collection: "Collection",
  product: "Product",
  cart: "Cart",
  article: "Article",
  landing: "Landing page",
  about: "About us",
  "how-it-works": "How it works",
  science: "Science and ingredients",
  reviews: "Reviews",
  quiz: "Quiz",
  compare: "Comparison",
  bundle: "Bundle",
  subscription: "Subscription",
  rewards: "Rewards",
  "gift-guide": "Gift guide",
  "size-guide": "Size guide",
  impact: "Our impact",
  faq: "Help and FAQ",
  stores: "Store finder",
  contact: "Contact",
  team: "Team",
  careers: "Careers",
  partners: "Partners",
  press: "Press",
  legal: "Legal",
  other: "Other",
} as const;
export type PageName = keyof typeof PAGE_NAMES;
export const isPageName = (v: unknown): v is PageName => typeof v === "string" && Object.hasOwn(PAGE_NAMES, v);

/** Whose a page's name is. 'address' is worked out when read; the other two are kept (page_names). */
export type NameSource = "person" | "ai" | "address";

/** What each name means, for Claude and for the person who picks one. Only where the label does not say it. */
export const PAGE_NAME_MEANS: Partial<Record<PageName, string>> = {
  collection: "a grid of products to choose from",
  product: "one product, with its price or a way to buy it, whatever its address",
  article: "a blog post, guide or story to read",
  landing: "made for an advert, an offer or one campaign: it sells one idea, product or benefit from top to bottom",
  about: "the brand's story, mission or values",
  "how-it-works": "how the product or the service works, step by step, or how to use it",
  science: "the science, technology, ingredients or materials behind the products",
  reviews: "customer reviews, results or before and after",
  quiz: "a quiz or a product finder",
  compare: "the brand or its products against others",
  bundle: "build a bundle or a box",
  subscription: "plans, membership, subscribe and save",
  rewards: "loyalty points, rewards, refer a friend",
  impact: "sustainability, giving back, the brand's footprint",
  faq: "questions and answers, help, shipping, returns, warranty",
  team: "founders, leadership, advisors, experts",
  partners: "affiliates, ambassadors, wholesale, developers",
  legal: "terms, privacy, policies, conformity, accessibility and other notices",
  other: "none of these",
};

/** The types whose address does not say what the page is. */
export const UNNAMED_TYPES: readonly string[] = ["page", "other"];

/** Pages about the company or its duties, not about its shop: they start unticked when pages are approved together, with this reason. */
const ABOUT_THE_COMPANY: Partial<Record<PageName, string>> = {
  legal: "Legal notice",
  team: "Company page",
  careers: "Company page",
  partners: "Company page",
  press: "Company page",
  contact: "Company page",
};
export const whyLeftOut = (name: PageName | null | undefined): string | null => (name && ABOUT_THE_COMPANY[name]) || null;

/** What a page is called on screen: its name, else its type. */
export function pageLabel(page: { type: string; name?: string | null }): string {
  return isPageName(page.name) ? PAGE_NAMES[page.name] : (PAGE_TYPE_LABEL[page.type] ?? page.type);
}

/** The label before the word "page": "Home page", "About us page", and "Landing page" as it is. */
export const asPage = (page: { type: string; name?: string | null }): string => `${pageLabel(page).replace(/ page$/, "")} page`;

/** The same inside a sentence: "more landing pages", "open the help and FAQ page". */
export const asPageInWords = (page: { type: string; name?: string | null }): string => {
  const said = asPage(page);
  return said[0].toLowerCase() + said.slice(1);
};

// The last part of the address (or the title) as words joined by "-". Each rule matches all of it unless it says otherwise:
// "learn-about-magnesium" is not About us, and "cookies" on a bakery is not a cookie notice.
const RULES: readonly [PageName, RegExp][] = [
  ["legal", /^(.+-)?(polic(y|ies)|conformity|disclaimers?|imprint|impressum|gdpr|ccpa|dmca)$|^(privacy|legal)(-.+)?$|^(terms|t-?c-?s?|tos)$|^terms-(and-conditions?|of-.+|conditions?|.*-?service|.*-?use)$|^cookies?-(policy|notice|settings|preferences|statement)$|^(.+-)?(legal|privacy|property|patent|safety-recall)-notices?$|^(do-not|dont)-sell(-.+)?$|^your-privacy-choices$|^trust-cent(er|re)$|^accessibility(-statement)?$|^conditions-of-.+$/],
  ["careers", /^(careers?|jobs|vacancies|work-(with|for)-us|join-(our|the)-team)$/],
  ["contact", /^(contact|contact-us|get-in-touch|contact-information)$/],
  ["team", /^(our-|the-|meet-(the|our)-)?(team|leadership(-team)?|founders?|experts?|doctors|board|advisors|advisory-board|scientific-advisory-board)$|^.+-(experts|leadership|founders|advisors|advisory-board)$/],
  ["press", /^(press|press-(kit|room|center|centre|releases?)|in-the-press|as-seen-in|newsroom|media-kit)$/],
  ["partners", /^(affiliates?|ambassadors?|partners?|partnerships?|influencers?|creators?|wholesale|collabs?)(-(program|programme|us|with-us|application|sign-?up))?$|^(become-(a|an)|partner-with)-.+$|^developers?$/],
  ["stores", /^(store|shop|retail)-(locator|finder|locations?)$|^find-(a|an|your|my)-(.+-)?(stores?|shops?|retailers?|stockists?)(-near-(you|me))?$|^(find-us|stockists|where-to-buy|retailers|our-stores|locations)$/],
  ["quiz", /^(.+-)?quiz(-.+)?$|^(product|routine|shade|skin|skincare|hair|scent|fragrance|formula|bra|fit|gift|mattress|style)-(finder|match|matcher)$|^find-your-(.+-)?(match|fit|shade|routine|scent|formula|flavou?r|blend|style|mattress|foundation|fragrance|product|supplement)$/],
  ["size-guide", /^sizing$|^(.+-)?(size|sizing|fit)-(guide|chart|help)$|^size-(and|&)-fit$|^(find|know|measure)-(my|your)-size$/],
  ["gift-guide", /^(.+-)?gift-guide(s|-.+)?$|^gifting$/],
  ["reviews", /^(our-|customer-|product-|all-|real-)?(reviews|testimonials|results)$|^before-(and|&)-after(s)?$|^(success|customer)-stories$/],
  ["rewards", /^(.+-)?(rewards|loyalty)(-program|-programme)?$|^(refer|referrals?|refer-a-friend|refer-friends|give-.+-get-.+)$/],
  ["subscription", /^(subscribe|subscriptions?|subscribe-(and|&)-save|memberships?|autoship|auto-ship|how-subscriptions?-works?)$|^(.+-)(subscriptions?|memberships?)$|^(our-|select-|choose-your-)?plans?(-and-pricing|-pricing)?$|^(.+-)?plans-(and-)?pricing$/],
  ["bundle", /^build-(a|an|your|your-own|my)-.+$|^(create|make)-your-(own-)?(bundle|box|set|kit)$|^bundle-builder$|^bundles?$/],
  ["compare", /^(compare|comparison|compare-.+|.+-comparison|.+-vs-.+|vs-.+|us-vs-them)$/],
  ["how-it-works", /^how-.*works?(-.+)?$|^how-to-use(-.+)?$|^(our|the)-process$|^how-(we-make|its-made|it-is-made)(-.+)?$/],
  ["science", /^(the-|our-)?(science|technology|ingredients|research|materials|formula)$|^(the-|our-)?science-(behind|of)-.+$|^clinical-(studies|trials|research|results)$|^ingredient-(glossary|list|library)$/],
  ["impact", /^(our-)?(impact|sustainability|planet|footprint|responsibility|commitments?)$|^(giving-back|social-impact|give-back|carbon-neutral|b-corp)$/],
  ["faq", /^(faqs?|help|help-cent(er|re)|support|customer-(service|care|support)|frequently-asked-questions|warranty|shipping|delivery|returns?|exchanges?|(shipping|delivery|returns?)-(and|&)-.+|shipping-(info|information|returns)|track(-your|-my)?-order|order-tracking)$/],
  ["about", /^(about|about-us|about-(the-)?(brand|company)|(our|the|brand)-(story|brand|company|mission|values|heritage|history|philosophy|purpose)|story|mission|who-we-are|what-we-believe|why-us|why-choose-us)$/],
  ["landing", /^(lp|landing|landing-page)(-.+)?$|^.+-(lp|landing|landing-page|advertorial|listicle|offer|promo)$|^(special-|exclusive-)?offers?$|^\d+-reasons(-.+)?$|^(.+-)?(black-friday|bfcm|cyber-monday)(-.+)?$/],
];
/** A part of the address before the last one that says what everything under it is: /legal/anything, /lp/anything. */
const FOLDERS: readonly [PageName, RegExp][] = [
  ["legal", /^(legal|policies|policy)$/],
  ["landing", /^(lp|l|landing|landing-pages|offers)$/],
  ["faq", /^(help|support|faq|faqs|help-center)$/],
  ["careers", /^(careers|jobs)$/],
];
/** A leading language or market part of the address (as page_match_key, migration 0045). */
const LOCALE = /^(en|fr|de|es|it|nl|pt|sv|da|no|nb|fi|pl|cs|ja|ko|zh|ar|he|tr|ru|el|hu|ro)([-_][a-z]{2,4})?$|^(us|gb|eu|au|ca|ie|nz|ch|at|be|dk|se|mx|br|sg|hk|jp|kr|in|ae|za|intl|global|row|ww)$/;

const words = (s: string) => s.toLowerCase().replace(/&amp;|&/g, " and ").replace(/['’.]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The store's own word in its host: "ouraring" of www.ouraring.com, "mudwtr" of shop.mudwtr.com. */
function brandOf(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  const tail = parts.length > 2 && /^(co|com|org|net)$/.test(parts.at(-2)!) ? 3 : 2;
  return (parts.at(-tail) ?? parts[0]).replace(/[^a-z0-9]/g, "");
}

/** "why-oura", "about-oura", "the-oura-story": the brand's own name where "us" would be. */
function aboutTheBrand(slug: string, brand: string): boolean {
  const said = /^(?:why-choose|why|about|meet|the)-(.+?)(?:-story|-difference|-way)?$/.exec(slug)?.[1].replace(/-/g, "");
  if (!said || said.length < 3 || (slug.startsWith("the-") && !/-(story|difference|way)$/.test(slug))) return false;
  return brand.startsWith(said) || said === brand;
}

function nameOfWords(slug: string, brand: string): PageName | null {
  if (!slug) return null;
  return RULES.find(([, rule]) => rule.test(slug))?.[0] ?? (aboutTheBrand(slug, brand) ? "about" : null);
}

/**
 * What the page's address or title says it is, or null when neither says it outright (Claude, or a person, then does).
 * Only for a page whose type does not say it. The address goes first: titles are written for search engines.
 */
export function nameFromAddress(page: { url: string; type: string; title?: string | null }): PageName | null {
  if (!UNNAMED_TYPES.includes(page.type)) return null;
  let url: URL;
  try { url = new URL(page.url); } catch { return null; }
  const brand = brandOf(url.hostname);
  let path: string[];
  try { path = decodeURIComponent(url.pathname).split("/"); } catch { path = url.pathname.split("/"); }
  const parts = path.map((p) => words(p.replace(/\.(html?|php|aspx?)$/i, ""))).filter(Boolean);
  if (parts.length > 1 && LOCALE.test(parts[0])) parts.shift();
  const last = parts.at(-1) ?? "";
  const folder = parts.slice(0, -1).map((p) => FOLDERS.find(([, rule]) => rule.test(p))?.[0]).find(Boolean);
  // A legal notice is one wherever it sits; any other folder only speaks when the page's own part does not.
  const own = nameOfWords(last, brand);
  if (own || folder) return folder === "legal" ? "legal" : own ?? folder ?? null;
  // The title's parts ("Cub Club Plans & Pricing | My ZOO Box"), in order: the first that says it.
  for (const part of (page.title ?? "").split(/\s+[|–—·•-]\s+|\s*[|:]\s+/)) {
    const name = nameOfWords(words(part), brand);
    if (name) return name;
  }
  return null;
}

/** A name kept in page_names, as a query reads it. */
export type StoredName = { name: string; source: string } | null | undefined;

/** The page's name and whose it is (the order above), or null when nobody knows. */
export function nameOf(page: { url: string; type: string; title?: string | null }, stored: StoredName): { name: PageName; source: NameSource } | null {
  if (stored?.source === "person" && isPageName(stored.name)) return { name: stored.name, source: "person" };
  const said = nameFromAddress(page);
  if (said) return { name: said, source: "address" };
  // Claude is only asked about pages whose type does not say it; a page of a known type keeps its type.
  if (stored && UNNAMED_TYPES.includes(page.type) && isPageName(stored.name) && stored.name !== "other") return { name: stored.name, source: "ai" };
  return null;
}
