// The A/B tests review at /review/ab (Ben, 10 Dec 2026), the pure half: no database, no network, client-safe. Runtime
// imports are relative, so the platform's tests can read this file too (web/src/server/ab-review-store.ts).
//
// Pinning a test's versions by itself rarely finds where a change shows, so a person goes through the live tests
// instead: each test with a short idea of what it changes and a link to see each version, and an answer: it can be
// pictured (on which page, and where on it, in their words), it cannot (and why), or later. The answers are kept in
// ab_test_reviews (migration 0043) for the crawler and, later, the learner.

import type { AbChange, AbPageRule } from "../contracts/ab-tests.ts";
import { nightlyLocal, timeLeft } from "./retake-progress.ts";

export const AB_VERDICTS = ["can", "cannot", "later"] as const;
export type AbVerdict = (typeof AB_VERDICTS)[number];

/** Why a test cannot be pictured, in the review's words. */
export const AB_REASONS = {
  "no-change": "No visible change",
  "cart-or-checkout": "Only in the cart or checkout",
  login: "Needs a login",
  other: "Something else",
} as const;
export type AbReason = keyof typeof AB_REASONS;

export const AB_REVIEW_LIMITS = { note: 1000, url: 2000, idea: 280 } as const;

/**
 * The piles of the review (Ben, 14 Dec 2026): to answer (with the skipped ones), answered "Can picture" and waiting for
 * the crawler's next run, missed by its last run, pictured, can't be pictured, every live test, and the finished ones.
 */
export const AB_FILTERS = ["open", "waiting", "missed", "pictured", "cannot", "all", "archive"] as const;
export type AbFilter = (typeof AB_FILTERS)[number];
export const AB_FILTER_LABELS: Record<AbFilter, string> = {
  open: "To answer", waiting: "Waiting", missed: "Missed", pictured: "Pictured", cannot: "Can’t picture", all: "All live", archive: "Finished",
};

/** Where a test stands: never pictured (price, shipping, offer), to answer, waiting for a run, missed, pictured, or can't be. */
export type AbStatus = "never" | "open" | "waiting" | "missed" | "pictured" | "cannot";

/** A reviewer's pictures: at most two of each version, each at most 5 MB, PNG, JPEG or WebP. */
export const AB_PICTURE_LIMITS = { bytes: 5 * 1024 * 1024, perVersion: 2, perAnswer: 12, types: ["image/png", "image/jpeg", "image/webp"] } as const;
export type AbPictureType = (typeof AB_PICTURE_LIMITS.types)[number];

/**
 * The part of the page a reviewer clicked on Blimp's picture of it (migration 0049). Blimp's parts have no id that
 * lasts from one capture to the next, so it is kept by its place: the section's id when the store gives one, its type,
 * its order on the page and where it starts (never its words: they may name people). The crawler finds it again by these.
 */
export type AbPart = {
  /** The part as Blimp has it now, for its picture on the card. */
  blockId: string | null;
  pageUrl: string;
  viewport: "desktop" | "mobile";
  elementId: string | null;
  type: string;
  index: number;
  top: number;
  height: number;
  text: string;
};

/** A reviewer's picture of one version. */
export type AbPicture = { id: string; versionId: string; url: string };

/** How the crawler's newest run went for an answer (ab_answer_runs, kept by ab-outcomes). */
export type AbRun = { at: string; outcome: "pictured" | "partly" | "not-pictured" | "skipped"; pictures: number; reason: string | null; checked: "match" | "no-match" | null };

/** When a "Can picture" answer is pictured (migration 0051): now, or later (Start all, or 02:00 UTC), as page retakes. */
export const AB_WHENS = ["now", "later"] as const;
export type AbWhen = (typeof AB_WHENS)[number];

export const AB_JOB_STATES = ["queued", "starting", "capturing", "uploading", "importing", "done", "failed"] as const;
export type AbJobState = (typeof AB_JOB_STATES)[number];

/** An answer's newest job (ab_picture_jobs): on its way, or ended. How it went is the answer's run; `note` says why one broke, or waits. */
export type AbJob = { id: string; state: AbJobState; note: string | null; requestedAt: string; etaAt: string | null; finishedAt: string | null };
export const jobActive = (job: AbJob | null) => !!job && job.state !== "done" && job.state !== "failed";

export type AbReviewVersion = {
  /** The tool's id of the version. */
  id: string;
  name: string;
  control: boolean;
  /** Share of visitors, 0 to 100, when the tool says. */
  share: number | null;
  /** What this version does, in plain words, when ab-describe wrote it. */
  idea: string | null;
  /** Where to see this version: the tool's preview link, or the version's own page. */
  link: string | null;
  /** A picture of this version exists. */
  pictured: boolean;
};

export type AbReviewAnswer = {
  id: string;
  verdict: AbVerdict;
  reason: AbReason | null;
  pageUrl: string | null;
  note: string | null;
  /** The part clicked, with "Can picture". */
  part: AbPart | null;
  /** The reviewer's pictures, with "Can picture". */
  pictures: AbPicture[];
  /** The crawler's newest run for this answer, once there was one. */
  run: AbRun | null;
  /** Left for later, since when: it starts with Start all, or at the next 02:00 UTC (migration 0051). */
  laterAt: string | null;
  /** Its newest job, once it was asked for. */
  job: AbJob | null;
  /** Who answered: the part of their email before the @. */
  by: string;
  at: string;
};

/**
 * What a test is to the reviewer, which decides what the card asks (Ben, 14 Dec 2026): a redirect (each version is
 * its own address), whole pages (another theme or template), a change on a page, or, by its description, nothing a
 * shopper sees. Price, shipping and offer tests are `never` instead.
 */
export const AB_LOOKS = ["redirect", "pages", "change", "hidden"] as const;
export type AbLook = (typeof AB_LOOKS)[number];
export const AB_LOOK_LABELS: Record<AbLook, string> = { redirect: "Redirect", pages: "Whole pages", change: "Page change", hidden: "Nothing visible" };

export type AbReviewTest = {
  /** Our id of the test (ab_experiments.id). */
  id: string;
  host: string;
  tool: string;
  name: string | null;
  type: string;
  /** The kind in a word: Content, Redirect, Theme, Price... */
  kind: string;
  /** What the test is to the reviewer (AB_LOOKS). */
  look: AbLook;
  /** What that means for this test, in one line. */
  lookNote: string;
  /** The test names its page (a rule, a redirect's page): the card fills it in. Otherwise the reviewer picks one. */
  pageGiven: boolean;
  /** Its rules or its description point at product pages: the card offers those first. */
  productFirst: boolean;
  /** Why it is never pictured; null when it may be. */
  never: string | null;
  /** A short idea of what it changes. */
  idea: string;
  /** Where it runs, in words. */
  where: string;
  /** Who sees it, when the tool limits it. */
  audience: string | null;
  /** The page to open it on. */
  page: string | null;
  /** Why there are no version links, when there are none. */
  linkNote: string | null;
  /** A template test that names no page: the links are made on a page of the template's kind (templateOf, linksOn). */
  template: AbTemplate | null;
  versions: AbReviewVersion[];
  firstLiveAt: string | null;
  /** The newest read of the store that found it live: the board lists only tests that read found. */
  lastSeenAt: string | null;
  /** Found live by the store's newest read. A finished test (stopped, ended or paused) is kept under Finished, with
   * its answer and its pictures, and is never asked about or opened with the tool's preview link again. */
  live: boolean;
  /** When it was marked ended, if it was. */
  endedAt: string | null;
  answer: AbReviewAnswer | null;
};

export type AbReviewStore = { host: string; home: string; tests: AbReviewTest[] };
export type AbReviewCounts = Record<AbFilter, number>;
export type AbReviewList = { stores: AbReviewStore[]; counts: AbReviewCounts };

/** A request the review cannot take, with the status the route answers. */
export class AbReviewError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 400, code = "BAD_REQUEST") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ---- Reading the view's rows ----

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" && v ? v : null);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

const KINDS: Record<string, string> = { content: "Content", redirect: "Redirect", theme: "Theme", price: "Price", shipping: "Shipping", offer: "Offer", unknown: "Unknown" };
const NEVER_KINDS = new Set(["price", "shipping", "offer"]);

/** The store's home page: where its site is, else its host. */
export function homeOf(origin: unknown, host: string): string {
  const o = str(origin);
  try {
    if (o) return new URL("/", o).href;
  } catch { /* the host instead */ }
  return `https://${host}/`;
}

/** An address a test names: a whole address, or a path of the store's own. Null for anything else ("rmktest"). */
export function addressOf(value: string | null | undefined, home: string): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  try {
    if (/^https?:\/\//i.test(v)) return new URL(v).href;
    if (v.startsWith("/") || /^(?:pages|products|collections|blogs)\//i.test(v)) return new URL(v.startsWith("/") ? v : `/${v}`, home).href;
  } catch { /* not an address */ }
  return null;
}

const NEGATIVE = /^not|^doesNot/i;

/**
 * The page to open a test on, from its page rules: the page a rule names (equals, or a path it starts with or
 * contains), else the home page. Product rules name no page: the home page, and a note to open a product.
 */
export function pageOf(rules: AbPageRule[], home: string): { url: string; note: string | null } {
  const positive = rules.filter((r) => !NEGATIVE.test(r.match) && r.value.trim());
  let note: string | null = null;
  for (const r of positive) {
    if (r.on !== "path" && r.on !== "url") continue;
    if (r.match === "equals") {
      const url = addressOf(r.value, home);
      if (url) return { url, note: null };
    }
    if (r.match === "starts-with" || r.match === "contains") {
      // "products/thick-full-hair-system", with no slash in front, is that product page too (addressOf).
      const url = addressOf(r.value, home);
      // A whole page (/pages/science), not a section of the store (/products/), which is no page of its own.
      if (url && /^\/[^/]+\/[^/]+/.test(new URL(url).pathname)) return { url, note: null };
      const v = clip(r.value.trim(), 60);
      note ??= r.match === "starts-with" ? `It runs on pages under ${v}: open one of them.` : `It runs on pages with “${v}” in the address: open one of them.`;
    }
  }
  if (note) return { url: home, note };
  if (positive.some((r) => r.on === "product")) return { url: home, note: "It runs on product pages: open one of the store’s products." };
  return { url: home, note: null };
}

/** Where a test runs, in plain words, in the words of the store page's tab (lib/ab-tests.ts, pagesShown). */
export function whereOf(rules: AbPageRule[]): string {
  if (!rules.length) return "Every page";
  const words = (r: AbPageRule): string => {
    if (r.on === "product") return "Chosen products";
    if (r.on === "query") return "Pages opened from certain links";
    if (r.on !== "path" && r.on !== "url") return "Some pages";
    const value = clip(r.value.trim(), 80);
    const path = clip(value.replace(/^https?:\/\/[^/]+/i, "").replace(/[?#].*$/, "").replace(/(.)\/+$/, "$1") || "/", 80);
    switch (r.match) {
      case "equals": return path === "/" ? "Home page" : path;
      case "not-equals": return `Every page but ${path === "/" ? "the home page" : path}`;
      case "starts-with": return `Pages under ${path}`;
      case "ends-with": return `Pages ending in “${value}”`;
      case "contains": return `Pages with “${value}” in the address`;
      case "not-contains": return `Pages without “${value}” in the address`;
      case "not-starts-with": return `Every page but those under ${path}`;
      case "not-ends-with": return `Pages not ending in “${value}”`;
      default: return NEGATIVE.test(r.match) ? `Pages not matching “${value}”` : "Pages matching a pattern";
    }
  };
  const all = [...new Set(rules.filter((r) => !(r.on === "other" && !r.value.trim())).map(words))];
  // A test on eleven chosen products (src/ab-products.ts) names eleven pages: five, and how many more.
  return [...all.slice(0, 5), ...(all.length > 5 ? [`and ${all.length - 5} more`] : [])].join("; ") || "Every page";
}

const changesOf = (v: unknown): AbChange[] => (Array.isArray(v) ? v.filter((c): c is AbChange => isObj(c) && typeof c.kind === "string") : []);

type Version = { id: string; name: string; control: boolean; share: number | null; changes: AbChange[]; summary: string | null };

function versionsOf(v: unknown): Version[] {
  return (Array.isArray(v) ? v : []).filter(isObj).map((x) => ({
    id: String(x.id ?? ""),
    name: str(x.name) ?? "Version",
    control: x.control === true,
    share: typeof x.share === "number" && Number.isFinite(x.share) ? Math.round(x.share * 10) / 10 : null,
    changes: changesOf(x.changes),
    summary: plainSummary(x.summary),
  })).filter((x) => x.id);
}

/** A description that says something: never ab-describe's "could not tell". */
function plainSummary(v: unknown): string | null {
  const s = str(v);
  if (!s || /could not tell|cannot tell|can't tell/i.test(s)) return null;
  return clip(s.replace(/\s+/g, " "), AB_REVIEW_LIMITS.idea);
}

/** A change in a few words of ours, for a test nobody described. */
function changeWords(c: AbChange, home: string): string | null {
  switch (c.kind) {
    case "text": {
      const to = strs(c.to).map((s) => s.replace(/\s+/g, " ").trim()).find(Boolean);
      if (!to) return "Changes a text";
      return /^\{\{.*\}\}$/.test(to) ? `Changes a text the store fills in (${clip(to, 40)})` : `Changes a text to “${clip(to, 80)}”`;
    }
    case "image": return "Swaps an image";
    case "hide": return "Hides part of the page";
    case "style": return "Restyles part of the page";
    case "class": return "Adds a style to the page";
    case "script": return "Runs its own code on the page";
    case "redirect": {
      const to = addressOf(c.to, home);
      return to ? `Sends visitors to ${pathWords(to)}` : "Sends visitors to another page";
    }
    case "theme": return "Shows another theme of the store";
    case "template": return "Shows another page template";
    case "price": return "Tests prices";
    case "shipping": return "Tests shipping";
    case "offer": return "Tests an offer";
    case "other": return str(c.note) ? clip(c.note, 80) : null;
  }
  return null;
}

const pathWords = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? "the home page" : clip(u.pathname, 70);
  } catch {
    return url;
  }
};

/** A short idea of what a test changes: a description of a version, else its changes in our words, else its name. */
export function ideaOf(versions: { control: boolean; changes: AbChange[]; summary: string | null }[], name: string | null, home: string): string {
  const others = versions.filter((v) => !v.control);
  const described = others.map((v) => plainSummary(v.summary)).find(Boolean);
  if (described) return described;
  const words = [...new Set(others.flatMap((v) => v.changes.map((c) => changeWords(c, home))).filter((w): w is string => !!w))];
  if (words.length) return clip(words.slice(0, 3).join("; "), AB_REVIEW_LIMITS.idea);
  return name ? `No change recorded: the test is called “${clip(name, 80)}”` : "No change recorded";
}

/** Who sees a test, when the tool limits it. */
export function audienceOf(a: unknown): string | null {
  if (!isObj(a)) return null;
  const parts = [
    strs(a.countries).length ? `visitors from ${strs(a.countries).join(", ")} only` : "",
    strs(a.excludedCountries).length ? `not visitors from ${strs(a.excludedCountries).join(", ")}` : "",
    strs(a.devices).length ? `${strs(a.devices).join(" and ")} only` : "",
    ...strs(a.rules),
  ].filter(Boolean);
  return parts.length ? clip(parts.join("; "), 200) : null;
}

/** A test aimed at one kind of device shows on no other, preview link or not (docs/AB-PINNING.md). */
export function deviceNote(a: unknown): string | null {
  const devices = isObj(a) ? strs(a.devices).map((d) => d.toLowerCase()) : [];
  if (!devices.length || (devices.includes("mobile") && devices.includes("desktop"))) return null;
  if (devices.every((d) => d === "mobile" || d === "tablet")) return "Phones only: open the links in your browser’s phone view (F12, then the phone icon), or on a phone.";
  if (devices.every((d) => d === "desktop")) return "Computers only: open the links on a computer, not a phone.";
  return null;
}

const PREVIEW = "ig-preview";
const VERSION = "igTg";

/** The page with Shopify's ?view=<template>, or the page itself for the usual template. */
function withView(page: string, view: string | null): string {
  if (!view) return page;
  const u = new URL(page);
  u.searchParams.set("view", view);
  return u.href;
}

/** The tool's preview link of one version: the page with the version switched on, marked as a preview. */
export function previewLink(page: string, testId: string, versionId: string): string {
  const u = new URL(page);
  u.hash = "";
  u.searchParams.set(PREVIEW, testId);
  u.searchParams.set(VERSION, versionId);
  return u.href;
}

/**
 * The page a test runs on and where to see each version: a redirect's pages, a theme's preview, the home page's
 * template, or, for a change on the page, the tool's preview link. Null links, and a note, where none can be made.
 */
export function linksOf(t: { tool: string; toolId: string; versions: Version[]; rules: AbPageRule[]; home: string }): { page: string | null; links: (string | null)[]; note: string | null } {
  const all = t.versions.flatMap((v) => v.changes);
  const none = (page: string | null, note: string) => ({ page, links: t.versions.map(() => null), note });
  if (all.some((c) => NEVER_KINDS.has(c.kind))) return none(null, "Price, shipping and offer tests are never pictured.");
  const redirects = (v: Version) => v.changes.filter((c): c is Extract<AbChange, { kind: "redirect" }> => c.kind === "redirect");
  if (all.some((c) => c.kind === "redirect")) {
    const from = t.versions.flatMap(redirects).map((c) => addressOf(c.from, t.home)).find((u): u is string => !!u);
    if (!from) return none(null, "The redirect starts from no address that can be told.");
    return { page: from, links: t.versions.map((v) => (redirects(v).length ? addressOf(redirects(v)[0].to, t.home) : from)), note: null };
  }
  if (all.some((c) => c.kind === "theme")) {
    return {
      page: t.home,
      links: t.versions.map((v) => {
        const theme = v.changes.find((c): c is Extract<AbChange, { kind: "theme" }> => c.kind === "theme")?.theme ?? null;
        return v.control || !theme ? t.home : `${t.home}?preview_theme_id=${encodeURIComponent(theme)}`;
      }),
      note: null,
    };
  }
  if (all.some((c) => c.kind === "template")) {
    const shows = (v: Version) => v.changes.find((c): c is Extract<AbChange, { kind: "template" }> => c.kind === "template");
    const types = new Set(t.versions.map((v) => shows(v)?.template).filter(Boolean));
    // The home page's template shows on the home page; any other on a page the rules name, such as one of the test's
    // chosen products, whose pages the tests pass finds (src/ab-products.ts). None named: the reviewer finds one.
    const named = pageOf(t.rules, t.home).url;
    const page = types.size === 1 && types.has("index") ? t.home : namesPage(t.rules, t.home) && named !== t.home ? named : null;
    if (!page) return none(t.home, "A template on the pages that use it: find one of those pages.");
    // Intelligems' own preview link: its script undoes a plain ?view= link, keeping the visitor in the version it dealt
    // them, so both links showed one page (cocofloss, 14 Dec 2026).
    return { page, links: t.versions.map((v) => (t.tool === "intelligems" ? previewLink(page, t.toolId, v.id) : withView(page, shows(v)?.view ?? null))), note: null };
  }
  const { url, note } = pageOf(t.rules, t.home);
  if (t.tool !== "intelligems") return none(url, "Open the page: the tool picks the version.");
  return { page: url, links: t.versions.map((v) => previewLink(url, t.toolId, v.id)), note };
}

/**
 * A template test whose rules name no page (Art, 30 Dec 2026: ten open tests had no version links). The kind of page
 * its template shows on, and what a version's link is made of, so the card can make the links on one of Blimp's pages
 * of that kind, or on the page the reviewer picks (linksOn). `views` in the order of the test's versions.
 */
export type AbTemplate = { type: string; toolId: string; views: (string | null)[] };

/** The pages a kind of template shows on, in words: "product pages". */
export const templatePages = (type: string) => ({ product: "product pages", collection: "collection pages", page: "pages under /pages/", blog: "blog pages", article: "blog posts" })[type] ?? "pages that use it";

/** The kinds of template that show on pages of their own, which fitsTemplate knows. */
const TEMPLATE_KINDS = new Set(["product", "collection", "page", "blog", "article"]);

/**
 * Whether a template of this kind can show on the page, by Shopify's addresses, as the crawler has it
 * (src/ab-page-versions.ts templateFits): a product template on /products/<handle>, a collection's on
 * /collections/<handle> (not a product reached through it), a blog's on /blogs/<blog> (not one of its posts), a post's
 * on /blogs/<blog>/<post>, a page's on /pages/<handle>. Any other kind on no page.
 */
export function fitsTemplate(type: string, page: string): boolean {
  try {
    const path = new URL(page).pathname.toLowerCase();
    if (NOT_A_CHOICE.test(path)) return false;
    const [first, ...rest] = path.split("/").filter(Boolean);
    switch (type) {
      case "product": return first === "products" && rest.length === 1;
      case "collection": return first === "collections" && rest.length > 0 && !rest.includes("products");
      case "page": return first === "pages" && rest.length > 0;
      case "blog": return first === "blogs" && (rest.length === 1 || rest[1] === "tagged");
      case "article": return first === "blogs" && rest.length === 2 && rest[1] !== "tagged";
      default: return false;
    }
  } catch {
    return false;
  }
}

/** The test as a template test that names no page, or null: one kind of template, not the home page's, no page of its own. */
export function templateOf(t: { toolId: string; versions: Version[]; rules: AbPageRule[]; home: string }): AbTemplate | null {
  const all = t.versions.flatMap((v) => v.changes);
  if (all.some((c) => NEVER_KINDS.has(c.kind) || c.kind === "redirect" || c.kind === "theme") || !all.some((c) => c.kind === "template")) return null;
  const shows = (v: Version) => v.changes.find((c): c is Extract<AbChange, { kind: "template" }> => c.kind === "template");
  const types = new Set(t.versions.map((v) => shows(v)?.template).filter((x): x is string => !!x));
  const type = [...types][0];
  // The home page's template is on the home page; a kind with no page of its own (a gift card's, the 404 page's) has no links.
  if (types.size !== 1 || type === "index" || !TEMPLATE_KINDS.has(type)) return null;
  if (namesPage(t.rules, t.home) && pageOf(t.rules, t.home).url !== t.home) return null;
  return { type, toolId: t.toolId, views: t.versions.map((v) => shows(v)?.view ?? null) };
}

/**
 * Each version's link on a page the test does not name: a template test's on a page of its kind (the tool's preview
 * link, or Shopify's ?view= where the tool has none), and a page change's preview link carried over to another page.
 * Null where no link can be made there: a page the template cannot show on, a test without links, or its own page.
 */
export function linksOn(t: Pick<AbReviewTest, "tool" | "template" | "versions" | "page" | "live" | "never">, page: string): string[] | null {
  if (!t.live || t.never) return null;
  let at: URL;
  try {
    at = new URL(page);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(at.protocol)) return null;
  if (t.template) {
    if (!fitsTemplate(t.template.type, at.href)) return null;
    const { toolId, views } = t.template;
    return t.versions.map((v, i) => (t.tool === "intelligems" ? previewLink(at.href, toolId, v.id) : withView(at.href, views[i] ?? null)));
  }
  // A page change: the tool's own preview marks, on the page picked. Only where every version has them.
  if (t.page && samePlace(t.page, at.href)) return null;
  const out: string[] = [];
  for (const v of t.versions) {
    try {
      const from = new URL(v.link ?? "");
      const test = from.searchParams.get(PREVIEW);
      const version = from.searchParams.get(VERSION);
      if (!test || !version) return null;
      out.push(previewLink(at.href, test, version));
    } catch {
      return null;
    }
  }
  return out.length ? out : null;
}

// ---- What a test is to the reviewer (Ben, 14 Dec 2026) ----

/** A description that says the version looks like the original: only where a link goes, or what is tracked, changes. */
const LOOKS_SAME = /\blooks? (?:exactly |just )?the same\b|\bno visible\b|\bnothing (?:visible|a shopper sees)\b|\binvisible to (?:shoppers|visitors)\b|\bwithout any visible\b/i;
const PRODUCT_WORDS = /\bproduct pages?\b/i;

/**
 * What a test is to the reviewer, and that in one line. A redirect or another theme or template is whole pages, when
 * each version has its page; a test that only runs code, and whose every version's description says it looks the
 * same, is nothing visible (cheershealth's Amazon link, 13 Dec 2026); anything else is a change on a page.
 */
export function lookOf(t: { versions: Version[]; links: (string | null)[]; page: string | null; home: string }): { look: AbLook; note: string } {
  const all = t.versions.flatMap((v) => v.changes);
  const whole = t.links.length > 1 && t.links.every(Boolean);
  if (whole && all.some((c) => c.kind === "redirect")) {
    const from = t.page ? pathWords(t.page) : "a page";
    const to = [...new Set(t.links.filter((l): l is string => !!l && l !== t.page))];
    return { look: "redirect", note: to.length === 1 ? `Two different pages: some shoppers who open ${from} are sent to ${pathWords(to[0])} instead.` : `Different pages: some shoppers who open ${from} are sent to another page instead.` };
  }
  if (whole && all.some((c) => c.kind === "theme")) return { look: "pages", note: "Each version is the whole store in another theme." };
  if (whole && all.some((c) => c.kind === "template")) return { look: "pages", note: "Each version is the page in another template." };
  const others = t.versions.filter((v) => !v.control);
  const codeOnly = others.length > 0 && others.every((v) => v.changes.length > 0 && v.changes.every((c) => c.kind === "script"));
  if (codeOnly && others.every((v) => !!v.summary && LOOKS_SAME.test(v.summary))) {
    return { look: "hidden", note: "Its description says shoppers see nothing different: only its code changes, so there is nothing to picture." };
  }
  return { look: "change", note: "It edits, styles or adds to a page: say which page, and where on it." };
}

/** The test's own page: a rule names it, rather than the home page standing in for "every page". */
export function namesPage(rules: AbPageRule[], home: string): boolean {
  const { url, note } = pageOf(rules, home);
  if (note) return false;
  if (url !== home) return true;
  return rules.some((r) => !NEGATIVE.test(r.match) && (r.on === "path" || r.on === "url") && r.match === "equals" && addressOf(r.value, home) === home);
}

/** Its rules or its description point at product pages. */
export function pointsAtProducts(rules: AbPageRule[], versions: Version[], name: string | null): boolean {
  const positive = rules.filter((r) => !NEGATIVE.test(r.match));
  if (positive.some((r) => r.on === "product" || ((r.on === "path" || r.on === "url") && /(?:^|\/)products\//i.test(r.value)))) return true;
  return versions.some((v) => !!v.summary && PRODUCT_WORDS.test(v.summary)) || (!!name && PRODUCT_WORDS.test(name));
}

export type AbPageChoice = { url: string; type: string; given: boolean };

/** Two addresses of one page: the same host (www or not), path and query. */
export const samePlace = (a: string, b: string) => {
  const key = (u: string) => {
    try {
      const x = new URL(u);
      return `${x.hostname.replace(/^www\./, "")}${x.pathname.replace(/\/+$/, "") || "/"}${x.search}`;
    } catch {
      return u;
    }
  };
  return key(a) === key(b);
};
const NOT_A_CHOICE = /\/(?:cart|checkouts?|account|search)(?:\/|$)/i;

/**
 * The pages the card offers for "Can picture": the test's own page first when it names one, then the pages Blimp
 * captured of the store, product pages first when the test points there, else the home page first. Never the cart,
 * the checkout or a customer's own pages; at most `max`.
 */
export function pageChoices(pages: { url: string; type: string }[], t: Pick<AbReviewTest, "page" | "pageGiven" | "productFirst">, max = 6): AbPageChoice[] {
  const rank = (type: string) => (t.productFirst ? { product: 0, home: 1, collection: 2 } : { home: 0, product: 1, collection: 2 })[type as "home"] ?? 3;
  const out: AbPageChoice[] = t.pageGiven && t.page ? [{ url: t.page, type: "test", given: true }] : [];
  const offered = pages
    .filter((p) => p.type !== "cart" && !NOT_A_CHOICE.test(p.url))
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p.type) - rank(b.p.type) || a.i - b.i);
  for (const { p } of offered) {
    if (out.length >= max) break;
    if (!out.some((o) => samePlace(o.url, p.url))) out.push({ url: p.url, type: p.type, given: false });
  }
  return out;
}

/** Where a redirect runs, when its rules say nothing: only on the page it sends shoppers from, not "Every page". */
function redirectWhere(rules: AbPageRule[], page: string | null): string {
  return !rules.length && page ? `Only on ${pathWords(page)}` : whereOf(rules);
}

const rulesOf = (v: unknown): AbPageRule[] =>
  (Array.isArray(v) ? v : []).filter(isObj).map((p) => ({
    on: (typeof p.on === "string" ? p.on : "other") as AbPageRule["on"],
    match: typeof p.match === "string" ? p.match : "equals",
    value: typeof p.value === "string" ? p.value : "",
  }));

const isVerdict = (v: unknown): v is AbVerdict => typeof v === "string" && (AB_VERDICTS as readonly string[]).includes(v);
const isReason = (v: unknown): v is AbReason => typeof v === "string" && v in AB_REASONS;

export const pictureUrl = (id: string) => `/api/reviews/ab/pictures/${id}`;

const RUN_OUTCOMES = new Set(["pictured", "partly", "not-pictured", "skipped"]);

/** The crawler's run, as the store reads it (a row of ab_answer_runs as JSON), or null. */
export function runOf(v: unknown): AbRun | null {
  if (!isObj(v) || typeof v.outcome !== "string" || !RUN_OUTCOMES.has(v.outcome)) return null;
  const at = iso(v.at);
  if (!at) return null;
  return {
    at,
    outcome: v.outcome as AbRun["outcome"],
    pictures: typeof v.pictures === "number" ? v.pictures : 0,
    reason: str(v.reason),
    checked: v.checked === "match" || v.checked === "no-match" ? v.checked : null,
  };
}

/** The answer's newest job, as the store reads it (a row of ab_picture_jobs as JSON), or null. */
export function jobOf(v: unknown): AbJob | null {
  if (!isObj(v) || !isUuid(v.id) || typeof v.state !== "string" || !(AB_JOB_STATES as readonly string[]).includes(v.state)) return null;
  return { id: v.id, state: v.state as AbJobState, note: str(v.note), requestedAt: iso(v.requested_at) ?? "", etaAt: iso(v.eta_at), finishedAt: iso(v.finished_at) };
}

/** The reviewer's pictures, as the store reads them: [{ id, version }]. */
const picturesOf = (v: unknown): AbPicture[] =>
  (Array.isArray(v) ? v : []).filter(isObj).filter((p) => isUuid(p.id) && typeof p.version === "string").map((p) => ({ id: String(p.id), versionId: String(p.version), url: pictureUrl(String(p.id)) }));

/** A test's answer, from the columns the store reads (answer_id, verdict, reason, page_url, note, part, pictures, run, later_at, job, reviewer_label, answered_at). */
export function answerOf(row: Record<string, unknown>): AbReviewAnswer | null {
  if (!row.answer_id || !isVerdict(row.verdict)) return null;
  let part: AbPart | null = null;
  try {
    part = row.part == null ? null : cleanPart(row.part);
  } catch {
    part = null;
  }
  return {
    id: String(row.answer_id),
    verdict: row.verdict,
    reason: isReason(row.reason) ? row.reason : null,
    pageUrl: str(row.page_url),
    note: str(row.note),
    part,
    pictures: picturesOf(row.pictures),
    run: runOf(row.run),
    laterAt: iso(row.later_at),
    job: jobOf(row.job),
    by: (str(row.reviewer_label) ?? "someone").split("@")[0],
    at: iso(row.answered_at) ?? "",
  };
}

/** One test of the view (ab_tests_review), with its answer. */
export function reviewTest(row: Record<string, unknown>): AbReviewTest {
  const host = String(row.host ?? "");
  const home = homeOf(row.origin, host);
  const versions = versionsOf(row.variations);
  const rules = rulesOf(row.pages);
  const type = str(row.type) ?? "unknown";
  const tool = str(row.tool) ?? "";
  const pictured = new Set(strs(row.pictured));
  const all = versions.flatMap((v) => v.changes);
  const live = row.live !== false;
  const never = NEVER_KINDS.has(type) || all.some((c) => NEVER_KINDS.has(c.kind)) ? "Price, shipping and offer tests are never pictured." : null;
  const links = linksOf({ tool, toolId: String(row.tool_id ?? ""), versions, rules, home });
  const template = never || !live ? null : templateOf({ toolId: String(row.tool_id ?? ""), versions, rules, home });
  const look = lookOf({ versions, links: links.links, page: links.page, home });
  return {
    id: String(row.id),
    host,
    tool,
    name: str(row.name),
    type,
    kind: KINDS[type] ?? "Unknown",
    look: look.look,
    lookNote: template ? `Each version is one of the store’s ${templatePages(template.type)} in another template: say which page you saw it on, and where.` : look.note,
    pageGiven: look.look === "redirect" || look.look === "pages" || namesPage(rules, home),
    productFirst: template?.type === "product" || pointsAtProducts(rules, versions, str(row.name)),
    never,
    idea: ideaOf(versions, str(row.name), home),
    where: look.look === "redirect" ? redirectWhere(rules, links.page) : whereOf(rules),
    audience: audienceOf(row.audience),
    page: never || !live ? null : links.page,
    // A template test that names no page says where its links open itself (the card, from `template`).
    linkNote: never || !live ? null : [deviceNote(row.audience), template ? null : links.note].filter(Boolean).join(" ") || null,
    template,
    // A preview link only ever with the id of a live test (docs/AB-PINNING.md): a finished test has none.
    versions: versions.map((v, i) => ({ id: v.id, name: v.name, control: v.control, share: v.share, idea: v.summary, link: never || !live ? null : links.links[i], pictured: pictured.has(v.id) })),
    firstLiveAt: iso(row.first_live_at),
    lastSeenAt: iso(row.last_seen_at),
    live,
    endedAt: iso(row.ended_at),
    answer: answerOf(row),
  };
}

type Standing = Pick<AbReviewTest, "never" | "answer" | "live"> & { versions?: Pick<AbReviewVersion, "pictured">[] };

/**
 * Where a test stands: pictured once every version has a picture, or the crawler's newest run for its answer pictured
 * it; otherwise by its answer: none or skipped, to answer; "Can picture", waiting (left for later, or on its way), or
 * missed by the newest run (or by one that broke); "Can't picture".
 */
export function statusOf(t: Standing): AbStatus {
  if (t.never) return "never";
  if (t.versions?.length && t.versions.every((v) => v.pictured)) return "pictured";
  const a = t.answer;
  if (!a || a.verdict === "later") return "open";
  if (a.verdict === "cannot") return "cannot";
  if (stillLater(a) || jobActive(a.job)) return "waiting";
  if (brokeOff(a)) return "missed";
  if (a.run) return a.run.outcome === "pictured" ? "pictured" : "missed";
  return a.job ? "missed" : "waiting";
}

/** Whether an answer left for later still waits: not once a run has tried it since (the command, run by hand). */
const stillLater = (a: Pick<AbReviewAnswer, "run" | "laterAt">) => !!a.laterAt && (!a.run || Date.parse(a.run.at) < Date.parse(a.laterAt));

/** Whether the newest word on an answer is a job that failed: its run broke, or what it pictured never reached Blimp. */
const brokeOff = (a: Pick<AbReviewAnswer, "run" | "job">) => a.job?.state === "failed" && (!a.run || Date.parse(a.run.at) < Date.parse(a.job.finishedAt ?? a.job.requestedAt));

/** Whether a test's answer is left for later: what Start all starts. */
export const isLater = (t: Standing) => t.live && statusOf(t) === "waiting" && !!t.answer?.laterAt;
/** Whether a test is on its way: the page looks again every few seconds while one is. */
export const isOnItsWay = (t: Standing) => t.live && statusOf(t) === "waiting" && jobActive(t.answer?.job ?? null);

/** Whether a test is in a pile: All live holds every live test; Finished the tests no longer live, whatever their answer. */
export function inPile(t: Standing, pile: AbFilter): boolean {
  if (pile === "archive") return !t.live;
  if (!t.live) return false;
  return pile === "all" || statusOf(t) === pile;
}

export function countsOf(tests: Standing[]): AbReviewCounts {
  const counts: AbReviewCounts = { open: 0, waiting: 0, missed: 0, pictured: 0, cannot: 0, all: 0, archive: 0 };
  for (const t of tests) for (const pile of AB_FILTERS) if (inPile(t, pile)) counts[pile]++;
  return counts;
}

/** The view's rows, store by store (by host), each store's tests in the order they went live. */
export function reviewList(rows: Record<string, unknown>[]): AbReviewList {
  const by = new Map<string, AbReviewStore>();
  for (const row of rows) {
    const t = reviewTest(row);
    const store = by.get(t.host) ?? { host: t.host, home: homeOf(row.origin, t.host), tests: [] };
    store.tests.push(t);
    by.set(t.host, store);
  }
  const stores = [...by.values()].sort((a, b) => a.host.localeCompare(b.host));
  for (const s of stores) s.tests.sort((a, b) => (a.firstLiveAt ?? "").localeCompare(b.firstLiveAt ?? "") || a.id.localeCompare(b.id));
  return { stores, counts: countsOf(stores.flatMap((s) => s.tests)) };
}

// ---- An answer, as the route receives it ----

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export const isWhen = (v: unknown): v is AbWhen => typeof v === "string" && (AB_WHENS as readonly string[]).includes(v);

/** `partId`: the part clicked on Blimp's picture of the page; the server keeps it by its place (AbPart). */
export type CleanAnswer = { testId: string; verdict: AbVerdict; reason: AbReason | null; pageUrl: string | null; note: string | null; partId: string | null; pictures: string[]; when: AbWhen };

const webAddress = (v: unknown, what: string): string => {
  const raw = typeof v === "string" ? v.trim() : "";
  let url: URL | null = null;
  try { url = raw ? new URL(raw) : null; } catch { url = null; }
  if (!url || !/^https?:$/.test(url.protocol)) throw new AbReviewError(`Give ${what}, as a web address.`);
  if (url.href.length > AB_REVIEW_LIMITS.url) throw new AbReviewError(`${what[0].toUpperCase()}${what.slice(1)} is too long.`);
  return url.href;
};
const whole = (v: unknown, min = 0) => typeof v === "number" && Number.isInteger(v) && v >= min && v < 1_000_000;

/** A part as it is kept, or AbReviewError: the server makes it from Blimp's own part (ab-review-store.ts), never the browser. */
export function cleanPart(v: unknown): AbPart {
  if (!isObj(v)) throw new AbReviewError("part must be the part of the page you clicked.");
  if (v.viewport !== "desktop" && v.viewport !== "mobile") throw new AbReviewError("part.viewport must be desktop or mobile.");
  const type = str(v.type);
  if (!type || type.length > 80) throw new AbReviewError("part.type must be the part's type.");
  if (!whole(v.index) || !whole(v.top) || !whole(v.height, 1)) throw new AbReviewError("part.index, part.top and part.height must be whole numbers.");
  if (v.blockId != null && !isUuid(v.blockId)) throw new AbReviewError("part.blockId must be a part's id.");
  const elementId = str(v.elementId);
  return {
    blockId: v.blockId == null ? null : String(v.blockId),
    pageUrl: webAddress(v.pageUrl, "the part's page"),
    viewport: v.viewport,
    elementId: elementId ? elementId.slice(0, 300) : null,
    type,
    index: v.index as number,
    top: v.top as number,
    height: v.height as number,
    text: (typeof v.text === "string" ? v.text.replace(/\s+/g, " ").trim() : "").slice(0, 400),
  };
}

/**
 * An answer as it may be kept, or AbReviewError: the test's id, a verdict, a reason for "cannot" and only for it, a
 * web address for "can" (the page to picture) and when to picture it (later unless it says now), and a note of at most
 * AB_REVIEW_LIMITS.note characters.
 */
export function cleanAnswer(input: Record<string, unknown>): CleanAnswer {
  if (!isUuid(input.testId)) throw new AbReviewError("testId must be the test's id.");
  if (!isVerdict(input.verdict)) throw new AbReviewError("verdict must be can, cannot or later.");
  const verdict = input.verdict;
  const note = typeof input.note === "string" ? input.note.replace(/\r\n?/g, "\n").trim() : "";
  if (note.length > AB_REVIEW_LIMITS.note) throw new AbReviewError(`The note is longer than ${AB_REVIEW_LIMITS.note} characters.`);
  let reason: AbReason | null = null;
  if (verdict === "cannot") {
    if (!isReason(input.reason)) throw new AbReviewError("Say why it cannot be pictured.");
    reason = input.reason;
  }
  let pageUrl: string | null = null;
  if (verdict === "can") pageUrl = webAddress(input.pageUrl, "the page to picture");
  if (input.partId != null && !isUuid(input.partId)) throw new AbReviewError("partId must be a part of the page.");
  const partId = input.partId == null ? null : String(input.partId);
  const pictures = input.pictures == null ? [] : Array.isArray(input.pictures) ? input.pictures : null;
  if (!pictures || !pictures.every(isUuid)) throw new AbReviewError("pictures must be the ids of your pictures.");
  if (pictures.length > AB_PICTURE_LIMITS.perAnswer) throw new AbReviewError(`At most ${AB_PICTURE_LIMITS.perAnswer} pictures an answer.`);
  if (verdict !== "can" && (partId || pictures.length)) throw new AbReviewError("A part and pictures go with Can picture only.");
  // Left out, it waits: nothing starts in AWS that nobody asked for now.
  const when = input.when ?? "later";
  if (!isWhen(when)) throw new AbReviewError("when must be now or later.");
  return { testId: input.testId, verdict, reason, pageUrl, note: note || null, partId, pictures: [...new Set(pictures as string[])], when };
}

/** What a picture's first bytes say it is: PNG, JPEG or WebP, else null (never what the browser claims). */
export function pictureType(head: Uint8Array): AbPictureType | null {
  const at = (i: number, ...b: number[]) => b.every((x, k) => head[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

/**
 * Words on the card for how the crawler's run went, from the ledger's reason (src/ab-capture-plan.ts CaptureTry), and
 * what to do next. The ledger's own words stay for whoever looks closer.
 */
export function runWords(run: AbRun, clicked = false): { line: string; fix: string | null } {
  const r = run.reason ?? "";
  if (run.outcome === "pictured") return { line: `Pictured: ${run.pictures} picture(s).`, fix: null };
  if (run.checked === "no-match") return { line: "Blimp’s pictures did not match yours.", fix: "Check the page and the part, or add clearer pictures." };
  if (/audience|a width the crawler does not take/i.test(r)) return { line: "The test is only for some shoppers, and Blimp never pretends to be one of them.", fix: null };
  if (/pinning stopped|preview bar|safety/i.test(r)) return { line: "A safety check stopped the run before it was pictured.", fix: null };
  if (/part of the page the test changes is not on it|not on the page|target/i.test(r)) return { line: "The part of the page the test changes was not on that page.", fix: "Pick another page." };
  // Every version was opened and read alike (src/ab-pin.ts chooseChanged): what differs is something Blimp does not
  // read, so a person has to point at it. With a part clicked the run pictures that part whatever it reads.
  if (!clicked && /changes no block of this page|no block looks different/i.test(r)) {
    return { line: "Blimp opened every version and they looked the same to it on that page.", fix: "Click the part that changes on Blimp’s picture of the page, or pick another page." };
  }
  if (/no block that changes|nothing to picture|changes on its own|could not tell|part you clicked/i.test(r)) {
    return clicked
      ? { line: "Blimp could not find the part you clicked on that page.", fix: "Click the part again, or add your pictures." }
      : { line: "Blimp could not tell which part of the page the test changes.", fix: "Click the part on Blimp’s picture of the page." };
  }
  if (/does not run on|not on this page|no test|not here|runs elsewhere/i.test(r)) return { line: "The test does not run on that page.", fix: "Pick a page it runs on." };
  // A version's page that sent the browser on (src/ab-page-versions.ts, src/ab-pin-visit.ts): another page here may
  // do the same, so the pictures are what is left to add.
  if (/opened another (?:address|page)/i.test(r)) {
    return run.outcome === "partly"
      ? { line: "Only some versions were pictured: for the rest, the store sent Blimp to another page.", fix: "Add your pictures." }
      : { line: "The store sent Blimp to another page each time it opened a version.", fix: "Pick another page, or add your pictures." };
  }
  return { line: run.outcome === "partly" ? "Only some versions were pictured." : "Blimp could not picture it.", fix: "Pick another page, or click the part." };
}

const JOB_STEPS: Record<Exclude<AbJobState, "done" | "failed">, string> = {
  queued: "Queued: the crawler starts within a minute or two",
  starting: "The crawler is starting",
  capturing: "Picturing it now",
  uploading: "Loading the pictures into Blimp",
  importing: "Loading the pictures into Blimp",
};

/**
 * Words on the card for an answer that waits: its step and the time left once it is on its way, or when it starts by
 * itself while it is left for later. Null for one that does not wait.
 */
export function waitWords(a: Pick<AbReviewAnswer, "laterAt" | "job">, now: number): { title: string; line: string } | null {
  const job = a.job;
  if (job && job.state !== "done" && job.state !== "failed") {
    const left = job.etaAt ? ` ${timeLeft(Math.max(0, Math.round((Date.parse(job.etaAt) - now) / 1000)))}.` : "";
    const trouble = job.state === "queued" && job.note ? ` ${job.note}` : "";
    return { title: `${JOB_STEPS[job.state]}${job.state === "queued" ? "." : "…"}`, line: `${left}${trouble}`.trim().replace(/^./, (c) => c.toUpperCase()) };
  }
  if (!a.laterAt) return null;
  // Why it waits, when a run put it back for the night.
  const why = job?.state === "done" && job.note && Date.parse(job.finishedAt ?? "") <= Date.parse(a.laterAt) ? `${job.note} ` : "";
  return { title: "Later.", line: `${why}Starts by itself at 02:00 UTC (${nightlyLocal(new Date(now))} your time), or with Start all under Waiting.` };
}

/** Why a "Can picture" answer was missed: the run that broke, when it is newer than the last one that ended, else how that one went. */
export function missedWords(a: Pick<AbReviewAnswer, "run" | "job" | "part">): { at: string; line: string; fix: string | null } | null {
  const { job, run } = a;
  if (job && brokeOff(a)) return { at: job.finishedAt ?? job.requestedAt, line: job.note ?? "The run broke off.", fix: null };
  if (run) return { at: run.at, ...runWords(run, !!a.part) };
  return job ? { at: job.finishedAt ?? job.requestedAt, line: job.note ?? "Nothing came of the run.", fix: null } : null;
}

// ---- The page's calls to /api/reviews/ab (staff only) ----

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { cache: "no-store", ...init, headers: { ...(typeof init?.body === "string" ? { "content-type": "application/json" } : {}), ...init?.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}.`);
  return body as T;
}

const post = <T>(body: Record<string, unknown>) => call<T>("/api/reviews/ab", { method: "POST", body: JSON.stringify(body) });

export const abReviewApi = {
  list: () => call<AbReviewList>("/api/reviews/ab"),
  counts: () => call<{ counts: AbReviewCounts }>("/api/reviews/ab?counts=1").then((r) => r.counts),
  answer: (body: { testId: string; verdict: AbVerdict; reason?: AbReason; pageUrl?: string; note?: string; partId?: string; pictures?: string[]; when?: AbWhen }) => post<{ answer: AbReviewAnswer }>({ action: "answer", ...body }),
  undo: (id: string) => post<{ answer: AbReviewAnswer | null }>({ action: "undo", id }),
  /** Picture a "Can picture" answer again, now or later. */
  again: (id: string, when: AbWhen) => post<{ answer: AbReviewAnswer }>({ action: "again", id, when }),
  /** Start all: every answer left for later is queued now. How many started. */
  startLater: () => post<{ started: number }>({ action: "start-later" }).then((r) => r.started),
  /** One picture of one version, sent as it is: the server checks what it is. */
  picture: (testId: string, versionId: string, file: Blob) => {
    const form = new FormData();
    form.set("testId", testId);
    form.set("versionId", versionId);
    form.set("file", file);
    return call<{ picture: AbPicture }>("/api/reviews/ab/pictures", { method: "POST", body: form, headers: {} });
  },
};
