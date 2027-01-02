// CONTRACT v1 · A/B test observations (A/B test tracking brief). Lane A's tests pass
// (src/ab-pass.ts) appends one line per store per pass to data/ab-tests/<day>.jsonl;
// Lane B imports them (platform/src/ab-import.ts). src/contract-check.ts in the repo
// root fails the type-check if the crawler's own types drift from this file.
// Sample: fixtures/ab-tests/observations.jsonl.

// Self-contained on purpose (no imports), like manifest.ts: the crawler type-checks
// this file under NodeNext resolution.

/** Testing tools the pass knows by name. Only Intelligems is read; the others are only seen. */
export type AbToolName = "intelligems" | "optimizely" | "vwo" | "convert" | "ab-tasty" | "kameleoon" | "dynamic-yield" | "monetate";

/** What one pass saw on one store: one JSON object per line. */
export type AbObservation = {
  /** The store as listed (lowercase, no www.). */
  host: string;
  /** When the page was read, ISO 8601. */
  observedAt: string;
  /**
   * ok          a testing tool's configuration was read. It may have nothing live.
   * unreadable  the page loads a testing tool we do not read (yet), or one whose configuration
   *             was not where we look; reason says which.
   * no-tool     the page was read and loads no testing tool we know. Says nothing about tests
   *             run on the store's own server, which nobody outside can see.
   * refused     src/polite.ts would not make the request (robots.txt, a dead host); reason says which.
   * error       the page or the tool's script did not load; reason says why.
   * A store on the block list leaves no line at all.
   */
  status: "ok" | "unreadable" | "no-tool" | "refused" | "error";
  reason?: string;
  /** The page the configuration was read from, after redirects. */
  pageUrl?: string;
  /** Testing tools the page loads, known by name, readable or not. */
  toolsSeen: AbToolName[];
  /** The configuration read, when status is ok. */
  reading?: AbReading;
};

export type AbReading = {
  tool: AbToolName;
  /** The tool's own number for this version of the configuration (Intelligems: buildId), when it has one. */
  build: string | null;
  /** The script the configuration came from. */
  scriptUrl: string;
  /** SHA-256 of `config` as canonical JSON, to tell configurations apart without comparing them. */
  configHash: string;
  /** The configuration as the tool publishes it, minus anything secret (tokens, keys). Staff only, never shown. */
  config: Record<string, unknown>;
  /** The experiments the configuration runs now, live or in preview. */
  experiments: AbExperiment[];
  /** Experiments the configuration still names but does not run: past or paused ones. Ids only. */
  traces: AbTrace[];
};

/** The kind of test, as the brief's display rules use it. */
export type AbTestType = "content" | "price" | "shipping" | "offer" | "redirect" | "theme" | "unknown";

export type AbExperiment = {
  /** The tool's own id. */
  id: string;
  /** The tool's name for it, when the configuration carries one (Intelligems' does not). */
  name: string | null;
  type: AbTestType;
  /** The tool's own word for the type, e.g. "content/onsiteEdits". */
  toolType: string | null;
  /** Set up and shown only to the store's own team in preview, not to shoppers. */
  preview: boolean;
  /** Where it runs. Empty: every page. */
  pages: AbPageRule[];
  /** Who takes part. */
  audience: AbAudience;
  variations: AbVariation[];
};

export type AbPageRule = {
  /** The part of the address compared, or "product" for a test on chosen products. */
  on: "path" | "url" | "query" | "product" | "other";
  /** equals, contains, starts-with, ends-with, matches (a pattern), and not-equals, not-contains, not-starts-with, not-ends-with. */
  match: string;
  value: string;
};

export type AbAudience = {
  /** Countries (ISO 3166 alpha-2) whose visitors take part. Empty: no country rule. */
  countries: string[];
  /** Countries whose visitors are left out. */
  excludedCountries: string[];
  /** "mobile", "desktop" or "tablet" when the test is limited to some. Empty: every device. */
  devices: string[];
  /** Any other rule, in plain words. Never the contents of a cookie or a script. */
  rules: string[];
};

export type AbVariation = {
  /** The tool's own id. */
  id: string;
  name: string;
  control: boolean;
  /** Share of the test's visitors, 0 to 100. */
  share: number | null;
  /** What it changes, where the configuration or the page says. Empty for the control. */
  changes: AbChange[];
};

export type AbChange =
  /** Adds a class to the page's <html> or <body>; the page's own CSS decides what that shows. */
  | { kind: "class"; on: "html" | "body"; className: string }
  /** Text shown instead of other text: the page holds both versions, or the tool replaces one with the other. */
  | { kind: "text"; from: string[]; to: string[] }
  | { kind: "image"; from: string | null; to: string | null }
  | { kind: "hide"; selector: string | null }
  /** Sends visitors to another address. */
  | { kind: "redirect"; from: string | null; to: string | null }
  /** Shows another theme, or another template of a page. */
  | { kind: "theme"; theme: string | null }
  /**
   * `template` is the kind of page (Shopify's template type: index, page, product). `view` (additive) is the
   * template the version shows, as Shopify's `?view=` takes it ("biotic-5rw-v2" for page.biotic-5rw-v2.json); null for
   * the page's usual template, absent on readings written before it existed.
   */
  | { kind: "template"; template: string | null; view?: string | null }
  /** Changes prices, shipping or an offer. Recorded only: the brief holds these back from every screen. */
  | { kind: "price" }
  | { kind: "shipping" }
  | { kind: "offer" }
  /** Runs its own script or styles, which are not read. */
  | { kind: "script" }
  | { kind: "style" }
  | { kind: "other"; note: string };

export type AbTrace = {
  /** The tool's id of the experiment. */
  id: string;
  /** The group that still lists it (Intelligems: an exclusion group's name). */
  group: string | null;
};

/**
 * What one variation does, in plain words (additive). Written by Claude from the variation's own part of the
 * tool's configuration: its code, styles, text edits and redirects, with the test's version names
 * (platform/src/ab-describe.ts, run after ab-import). Kept on the variation (ab_variations.described,
 * migration 0037), never by the tests pass. No class name, selector, address or code in any of it.
 */
export type AbDescribed = {
  /** One sentence: what a shopper sees differently in this version. Empty when Claude could not tell, or declined. */
  summary: string;
  /** Each change: the part of the page and what happens to it. */
  items: AbDescribedItem[];
  /**
   * True when the version's only changes alter a price, a discount, a shipping cost or an offer: nothing is
   * kept of them, and the description is never shown, like the price, shipping and offer tests themselves.
   */
  pricing: boolean;
  /**
   * How many changes to a price or an offer were left out of `items` (additive; absent when none). Those are
   * never kept; the rest of the description is shown. Before 2 Jan 2027 one such change held all of it back.
   */
  held?: number;
  /**
   * SHA-256 of what it was written from: the variation's part of the configuration, the test's name and pages,
   * the version names, the prompt's version and the model. A variation is described again when it changes.
   */
  hash: string;
  /** The model that wrote it, and when (ISO 8601). */
  model: string;
  at: string;
};

export type AbDescribedItem = {
  /** The part of the page, in plain words: "Add to cart button", "the headline at the top". */
  part: string;
  /** What happens to it: "turns green", "reads 'Shop the collection' instead". */
  change: string;
  /** Colours the change sets, as #rrggbb, when its styles or code name them. */
  colors: string[];
};
