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

/** What follows a name in a title without being part of it: "Noble\u00ae", "Nike.", "J.Crew:". */
const AFTER_NAME = /[\u00ae\u2122\u00a9.,:;!?|)\]"'\u201d\u2019]+$/;
/** A name written as its address: "Wayfair.com", "FirstCry.com". */
const AS_ADDRESS = /\.(?:com|net|org|co|io|shop|store)(?:\.[a-z]{2})?$/i;
const nameWord = (word: string) => word.replace(AFTER_NAME, "").replace(AS_ADDRESS, "");

/**
 * The store's name as the store writes it (Art, 22 Dec 2026: the Sites grid read "charlottetilbury", "barnesandnoble").
 * `brand` is the lower-case label of the domain (brandOf, above), which has lost the capitals, the spaces and the
 * "&": the home page's title still has them, so the name is the run of whole words in the title that spells the
 * label ("Charlotte Tilbury", "Barnes & Noble", "JB Hi-Fi", "reMarkable"). A title that never spells it (onepeloton:
 * "Peloton: Innovative exercise equipment") leaves the label, with a capital: "Onepeloton". Nothing is guessed from
 * part of a label, since "aloyoga" would become "Yoga", nor across a colon: patchplants is "Patchplants", not "Patch: Plants".
 *
 * The closing half of a bracket or quote is not part of a name ("(Nike)" is "Nike"), and neither is a spelling with
 * no capital letter: "on" and "allbirds" come out "On" and "Allbirds" (Buna's review of PR 218).
 *
 * A name that is already written with a capital, or is a host ("nike.com"), is left as it is.
 */
export function brandName(brand: string, title?: string | null): string {
  const label = brand.trim();
  if (!label || /[A-Z.]/.test(label)) return label;
  const needle = squash(label);
  const words = needle.length >= 2 && title ? title.trim().split(/\s+/) : [];
  // "&" is "and" in some addresses (barnesandnoble) and nothing in others (bang-olufsen).
  for (const and of ["and", ""]) {
    const spelt = (word: string) => squash(nameWord(word).replace(/&/g, and));
    for (let from = 0; from < words.length; from++) {
      if (!spelt(words[from])) continue;
      let run = "";
      for (let to = from; to < words.length; to++) {
        // "ALO | Yoga leggings": a name does not run across a divider.
        if (!spelt(words[to]) && words[to] !== "&") break;
        run += spelt(words[to]);
        if (!needle.startsWith(run)) break;
        if (run === needle) {
          const name = [...words.slice(from, to), nameWord(words[to])].join(" ").replace(/^[(\["'\u201c\u2018]+/, "");
          // A spelling with no capital is the word in passing ("built on Swiss engineering") or the address
          // ("allbirds.com"), not the name as written: look further, and fall back to the label with a capital.
          if (/\p{Lu}/u.test(name)) return name;
          break;
        }
        // "Patch: Plants Made Easy": what follows a colon is what the store says of itself, not its name.
        if (words[to].endsWith(":")) break;
      }
    }
  }
  return label.split(/[-_\s]+/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");
}
