// A store's name from its address, as the importer stores it in sites.brand: the lower-case label of the store's
// own domain (allbirds.com -> "allbirds", cultbeauty.co.uk -> "cultbeauty").
//
// Not the host's first label: a store on a subdomain came out named after the subdomain, so store.duolingo.com was
// "store", us.boden.com "us", store-usa.arduino.cc "store-usa" and shop.a24films.com "shop" (about 45 of the 926
// live stores on 10 Dec 2026). The domain's own label is the name, except where the subdomain is a brand of its own
// on a parent's domain (athleta.gap.com, bananarepublic.gap.com): there the page title names the subdomain and not
// the domain, and the subdomain is kept.

/** Second-level labels under a country code that make a two-part public suffix: co.uk, com.au, org.nz, ne.jp ... */
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "edu", "ac", "ne", "or", "go", "gen", "ltd", "plc", "nom", "biz", "info"]);
/** Two-part suffixes sold like top-level domains (CentralNic): stance.eu.com is the store "stance". */
const PSEUDO_SUFFIX = new Set(["eu.com", "uk.com", "us.com", "gb.net", "uk.net", "de.com", "jpn.com", "za.com"]);

/** The host's labels before its public suffix: shop.penguin.co.uk -> ["shop", "penguin"]. */
export function domainLabels(host: string): string[] {
  const labels = host.trim().toLowerCase().replace(/\.$/, "").replace(/^www\d*\./, "").split(".").filter(Boolean);
  if (labels.length < 2) return labels;
  const last2 = labels.slice(-2).join(".");
  const twoPart = labels.length > 2 && (PSEUDO_SUFFIX.has(last2) || (labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!)));
  return labels.slice(0, twoPart ? -2 : -1);
}

/** Letters and digits only, lower case: "Penny Arcade Store" -> "pennyarcadestore", so "penny-arcade" can be found in it. */
const squash = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

/**
 * The store's name from its host, and its page titles where a subdomain may be a brand of its own. A host with no
 * subdomain is named by its domain label, as it always was.
 */
export function brandOf(host: string, titles: (string | null | undefined)[] = []): string {
  const labels = domainLabels(host);
  if (labels.length === 0) return host.toLowerCase();
  const domain = labels.at(-1)!;
  if (labels.length === 1) return domain;
  const first = labels[0];
  // athleta.gap.com: "Shop Athleta for Women's Yoga Clothing" names Athleta and never Gap.
  if (!titlesName(titles, domain) && titlesName(titles, first) && !isGenericSubdomain(first)) return first;
  return domain;
}

/** Whether any of the titles names `label`, spaces and punctuation aside ("Penny Arcade Store" names "penny-arcade"). */
export function titlesName(titles: (string | null | undefined)[], label: string): boolean {
  const needle = squash(label);
  return needle.length >= 3 && titles.some((t) => Boolean(t) && squash(t!).includes(needle));
}

/** A subdomain that says what part of a store it is (shop, store-usa, us, intl), never whose. */
export function isGenericSubdomain(label: string): boolean {
  return GENERIC.test(label.toLowerCase());
}

/** Subdomains that say what part of a store it is, never whose: shop, store-usa, us, en-gb, intl ... */
const GENERIC = /^(?:(?:shop|store|shops|stores|merch|online|buy|m|mobile|intl|int|eur|global|world|international)(?:[-_]?[a-z]{2,3})?|[a-z]{2}(?:[-_][a-z]{2})?)$/;
