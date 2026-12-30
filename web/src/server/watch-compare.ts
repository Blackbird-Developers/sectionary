// What changed on a store's home page between two weekly checks (Competitor Watch, migration 60). Rules only, no model:
// the same two observations always give the same findings. Every finding is a draft a person decides on
// (watch-review.ts), and each states what was seen, never why the store did it or whether it worked.
//
// The importer's own diff (detectBlockChanges, import.ts) compares sections by position, so one new banner marks
// everything under it as changed. Here sections are matched by what they say, wherever they now sit. Left out: cookie
// notices, recommendations, menus and footers, timers and basket counts, the products inside a grid, and a banner that
// shows another of its slides.

import { createHash } from "node:crypto";
import type { WatchFindingKind } from "../contracts/api.ts";

/** One section of the page, top to bottom. */
export type SeenSection = {
  type: string; headline: string | null; text: string; button: string | null;
  /** Where the section sits on the check's picture, when it has one (watch-capture/2). Never compared. */
  box?: { top: number; height: number };
};
/** What a check saw. Two are compared only when the address, market, viewport and settings version agree. */
export type Observation = {
  url: string;
  market: string;
  viewport: "desktop" | "mobile";
  settingsVersion: number;
  observedAt: string;
  sections: SeenSection[];
  /** The picture of the page, when one was taken. The weekly job keeps it beside the check, not in the stored observation. */
  shot?: { key: string; width: number; height: number };
};
/**
 * `beforeSection` and `afterSection`: which section the change is about on each page, as its place in that
 * observation's `sections` (from 0), or null where that page has no such section. They say where to look on the two
 * pictures. They come from the words alone, and are no part of what makes two findings the same one (`key`).
 */
export type DraftFinding = {
  key: string; kind: WatchFindingKind; before: string | null; after: string | null; fact: string; interpretation: string;
  beforeSection: number | null; afterSection: number | null;
};
export type Comparison =
  | { outcome: "baseline"; findings: [] }
  | { outcome: "unchanged"; findings: [] }
  | { outcome: "changed"; findings: DraftFinding[] }
  | { outcome: "not-comparable"; problem: string; findings: [] };

const TIMER = /\b\d{1,3}\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?)\b|\b\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?\b|\(\d+\)/g;
/** Words as compared: no case, punctuation, timers or basket counts. Other numbers stay: "20% off" is not "25% off". */
const plain = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().replace(TIMER, " ").replace(/[^\p{L}\p{N}%£€$]+/gu, " ").trim();
const shown = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const clip = (s: string, max = 160) => (s.length <= max ? s : `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…`);

const CONSENT = /\b(?:we use cookies|cookie (?:settings|preferences|policy|consent)|accept (?:all )?cookies|your privacy choices|manage consent)\b/i;
const CONSENT_TYPE = /cookie|consent|gdpr/i;
const PERSONAL = /\b(?:recommended for you|you may also like|recently viewed|just for you|inspired by your)\b/i;
const FURNITURE = /^(?:header|footer|nav|menu|cart|announcement|newsletter)/i;
const GRID_TYPE = /product|collection|bestsell|recommend/i;
const PRICE = /[£€$]\s?\d|\d\s?[£€$]/g;

const isConsent = (s: SeenSection) => CONSENT_TYPE.test(s.type) || (s.text.length < 1200 && CONSENT.test(s.text));
const isFurniture = (s: SeenSection) => FURNITURE.test(s.type);
/** Products change daily and are often picked for the visitor: only a grid's heading counts. */
const isGrid = (s: SeenSection) => GRID_TYPE.test(s.type) || (s.text.match(PRICE)?.length ?? 0) >= 3;

/** A public offer in words, from a short strip or a banner. Delivery and returns terms are left out. */
const OFFER = /[^.!?|•·\n]*\b(?:\d{1,2}\s?% off|save (?:up to )?[£€$]?\d+%?|free (?:gift|box|trial|month|sample)|first (?:box|order|month)[^.!?|•·\n]{0,20} free|buy one get one|half price)\b[^.!?|•·\n]*/i;
const offerIn = (sections: SeenSection[]): { words: string; at: number } | null => {
  for (const [at, s] of sections.entries()) {
    if (isConsent(s) || isGrid(s) || PERSONAL.test(s.text)) continue;
    const found = shown(s.text).match(OFFER)?.[0].trim();
    if (found && found.length <= 160) return { words: found, at };
  }
  return null;
};

const words = (s: string) => new Set(s.split(" ").filter((w) => w.length > 2));
function alike(a: string, b: string): number {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

/** `at`: the section's place in the observation, before anything was left out. */
type Row = SeenSection & { said: string; head: string; grid: boolean; at: number };
const contentOf = (o: Observation): Row[] =>
  o.sections
    .map((s, at) => ({ ...s, at }))
    .filter((s) => !isConsent(s) && !isFurniture(s) && !PERSONAL.test(s.text))
    .map((s) => ({ ...s, said: plain(s.text), head: plain(s.headline), grid: isGrid(s) }))
    .filter((s) => s.said || s.head);

/** Pairs each old section with the new one that is the same section: same words, then same heading, then mostly the same words. */
function match(before: Row[], after: Row[]): Map<Row, Row> {
  const pairs = new Map<Row, Row>();
  const left = new Set(after);
  const take = (test: (a: Row, b: Row) => boolean) => {
    for (const a of before) {
      if (pairs.has(a)) continue;
      const b = [...left].find((x) => test(a, x));
      if (b) { pairs.set(a, b); left.delete(b); }
    }
  };
  take((a, b) => a.said === b.said);
  take((a, b) => Boolean(a.head) && a.head === b.head);
  const close = before.filter((a) => !pairs.has(a))
    .flatMap((a) => [...left].map((b) => ({ a, b, score: alike(a.said, b.said) })))
    .filter((x) => x.score >= 0.5)
    .sort((x, y) => y.score - x.score);
  for (const { a, b } of close) if (!pairs.has(a) && left.has(b)) { pairs.set(a, b); left.delete(b); }
  return pairs;
}

/** Whether `text` says `part` somewhere other than in `own`: "A tea a month, from £9" is not "A tea a month" seen again. */
const saysApartFrom = (text: string, own: string, part: string) => ` ${own ? ` ${text} `.replace(` ${own} `, " | ") : text} `.includes(` ${part} `);
/** A rotating banner shows another of its slides: one heading is in what the other check read, beside that one's own heading. */
const rotated = (a: Row, b: Row) => Boolean(a.head && b.head) && (saysApartFrom(a.said, a.head, b.head) || saysApartFrom(b.said, b.head, a.head));
const worthSaying = (s: Row) => Boolean(s.head) && s.said.length >= 40;

const WHY: Record<WatchFindingKind, string> = {
  headline: "The main headline sets what a new visitor compares you on. This shows what the page now says first, not whether it works better.",
  button: "The main button names the first step a visitor is asked to take. This shows the new wording, not whether more people press it.",
  offer: "Visitors who compare stores will see this offer. It is what the page showed on the day, and may not be shown to everyone.",
  "section-changed": "The store reworded a part of its home page. This shows the new wording, not whether it works better.",
  "section-added": "A new section gives visitors something the page did not say before. It may be seasonal.",
  "section-removed": "The page no longer says this on the home page. It may have moved to another page.",
};

const draft = (kind: WatchFindingKind, before: string | null, after: string | null, fact: string, beforeSection: number | null, afterSection: number | null): DraftFinding => ({
  key: `${kind}:${createHash("sha256").update(JSON.stringify([plain(before), plain(after)])).digest("hex").slice(0, 24)}`,
  kind, before, after, fact, interpretation: WHY[kind], beforeSection, afterSection,
});

const samePage = (a: string, b: string) => {
  const key = (u: string) => { const x = new URL(u); return x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/+$/, ""); };
  try { return key(a) === key(b); } catch { return false; }
};

/** Past this many changes in a week, the page is more likely half loaded or another version than edited. */
const MOST = 6;

/** `before`: the last approved check of the same profile, null for its first. */
export function compareChecks(before: Observation | null, after: Observation): Comparison {
  const no = (problem: string): Comparison => ({ outcome: "not-comparable", problem, findings: [] });
  const now = contentOf(after);
  // With no heading anywhere there is nothing to tell a change by, and "no change" would be a guess.
  if (!now.some((s) => s.head)) return no("empty-page");
  if (!before) return { outcome: "baseline", findings: [] };
  if (!samePage(before.url, after.url)) return no("other-address");
  if (before.market !== after.market || before.viewport !== after.viewport || before.settingsVersion !== after.settingsVersion) return no("other-view");

  const then = contentOf(before);
  const pairs = match(then, now);
  const kept = pairs.size / Math.max(then.length, 1);
  if (then.length >= 4 && (kept < 0.4 || now.length < then.length * 0.5)) return no("too-different");

  const findings: DraftFinding[] = [];
  const told = new Set<Row>();

  // The main banner: the first section with a heading. One that was swapped for another is a new headline, told once;
  // one that only moved down, because something was put above it, is not.
  const lead = (rows: Row[]) => rows.find((s) => s.head && !s.grid);
  const oldLead = lead(then), newLead = lead(now);
  const matched = new Set(pairs.values());
  const partner = oldLead && (pairs.get(oldLead) ?? (newLead && !matched.has(newLead) ? newLead : undefined));
  if (oldLead && partner) {
    told.add(oldLead).add(partner);
    const other = rotated(oldLead, partner);
    if (!other && partner.head && partner.head !== oldLead.head) {
      const a = clip(shown(oldLead.headline)), b = clip(shown(partner.headline));
      findings.push(draft("headline", a, b, `The main headline changed from “${a}” to “${b}”.`, oldLead.at, partner.at));
    }
    const a = shown(oldLead.button), b = shown(partner.button);
    if (!other && a && b && plain(a) !== plain(b)) findings.push(draft("button", a, b, `The main button changed from “${a}” to “${b}”.`, oldLead.at, partner.at));
  }

  // The offer, read from the strips at the top and the banners, menus included. The headline may be the offer: told once.
  const offerWas = offerIn(before.sections), offerIs = offerIn(after.sections);
  const a = offerWas?.words ?? null, b = offerIs?.words ?? null;
  const inHeadline = (s: string | null) => Boolean(s) && findings.some((f) => f.kind === "headline" && [f.before, f.after].some((h) => plain(h).includes(plain(s)) || plain(s).includes(plain(h))));
  // Still somewhere on the page: another strip is merely shown first.
  const still = a && after.sections.some((s) => saysApartFrom(plain(s.text), plain(b), plain(a)));
  const already = b && before.sections.some((s) => saysApartFrom(plain(s.text), plain(a), plain(b)));
  if (plain(a) !== plain(b) && !still && !already && !inHeadline(a) && !inHeadline(b)) {
    const x = a && clip(a), y = b && clip(b);
    findings.push(draft("offer", x, y,
      x && y ? `The offer on the page changed from “${x}” to “${y}”.` : y ? `The page now shows an offer: “${y}”.` : `The offer “${x}” is no longer on the page.`,
      offerWas?.at ?? null, offerIs?.at ?? null));
  }

  const inOffer = (head: string) => findings.some((f) => f.kind === "offer" && plain(f.after).includes(head));
  const saysOffer = (s: Row) => findings.some((f) => f.kind === "offer" && [f.before, f.after].some((o) => o && s.said.includes(plain(o))));
  for (const [was, is] of pairs) {
    if (told.has(was) || was.grid || is.grid || !was.head || !is.head || was.head === is.head || rotated(was, is)) continue;
    const x = clip(shown(was.headline)), y = clip(shown(is.headline));
    if (saysOffer(is) && inOffer(is.head)) continue;
    findings.push(draft("section-changed", x, y, `The section “${x}” now says “${y}”.`, was.at, is.at));
  }
  for (const s of now) {
    if (matched.has(s) || told.has(s) || !worthSaying(s) || saysOffer(s)) continue;
    const h = clip(shown(s.headline));
    findings.push(draft("section-added", null, h, `A new section appeared: “${h}”.`, null, s.at));
  }
  for (const s of then) {
    if (pairs.has(s) || told.has(s) || !worthSaying(s) || saysOffer(s)) continue;
    const h = clip(shown(s.headline));
    findings.push(draft("section-removed", h, null, `The section “${h}” is no longer on the page.`, s.at, null));
  }

  if (findings.length > MOST) return no("too-different");
  return findings.length ? { outcome: "changed", findings } : { outcome: "unchanged", findings: [] };
}
