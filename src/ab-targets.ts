// Tests that cannot show (Ben, 11 Dec 2026): an A/B test whose change aims at a part of the page that is not there.
//
// A text or image edit in Intelligems names the part of the page it changes by CSS selectors (querySelectors), and a
// text edit names the text it looks for there (find). When the store changes its page after the test was made (a new
// theme gives every section a new id), the selectors match nothing and the test changes nothing: the tool still splits
// its shoppers, but every one sees the same page. actandacre's three "New - Bullet Points" tests aimed at
// #ia-block-template--19339902287971__..., a section id the store's September theme had; its November and December
// themes gave the section other numbers, and a person looking for the change found none.
//
// The capture looks for those parts on the page it has just captured (src/capture-page.ts, with --pin), at each width,
// before any pinned visit: where every part of every version is missing, the pinned visits are not made at that width
// (src/ab-pin-visit.ts), and the ledger line says so (src/ab-capture-plan.ts CaptureTry.target). A test missing at every
// width is left alone for AB_TARGET_RECHECK_DAYS, or until the store edits it (its key changes), then looked for again.
// platform's `npm run ab-broken` turns the ledger's findings into Blimp's own "Can't picture" answer on /review/ab.
//
// Only what can be told for sure counts. A test with a script, styles, a redirect or an edit that hides or removes
// something is never called broken: what it does cannot be looked for. An edit's own version may already be applied
// on the captured page (the capture is dealt a version like any shopper), so a text edit's part counts as there when
// either its old text or its new text is. A selector the browser cannot read leaves the part unknown, never missing.
import { createHash } from 'node:crypto';
import type { AbReading } from '../web/src/contracts/ab-tests.js';

/** Days a test found broken is left alone before it is looked for again, unless the store edits it first. */
export const AB_TARGET_RECHECK_DAYS = 7;

/** The capture's words for a test whose every part is missing at a width (src/ab-pin-visit.ts). */
export const TARGET_GONE = 'the part of the page the test changes is not on it';

/** One part of the page a version changes: where the tool looks (no selector: the whole page), and the text it looks for. */
export type TargetPart = { selectors: string[]; texts: string[] };

/** What a test's versions aim at, and a key that changes when the store edits where they aim. */
export type TestTargets = { key: string; parts: TargetPart[] };

/** Whether a part is on the page: there, not there, or not to be told (a selector the browser cannot read). */
export type TargetSeen = 'found' | 'missing' | 'unknown';

/** A test's parts as looked for at one width, or over every width a capture looked (gone: missing at every one). */
export type TargetCheck = { key: string; gone: boolean };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const objs = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Text a page's text can be searched for as it is: not a pattern, no markup, no character written as an entity. */
const plainText = (s: string | null, regex: boolean): string | null => (s && !regex && !/[<>&]/.test(s) ? norm(s) || null : null);

/** What one Intelligems edit aims at, or null when it cannot be told. */
function partOf(edit: Obj): TargetPart | null {
  const type = (str(edit.onsiteEditType) ?? '').toLowerCase();
  if (edit.remove === true || type === 'hide' || type === 'remove') return null;
  const selectors = (Array.isArray(edit.querySelectors) ? edit.querySelectors : []).map(str).filter((s): s is string => !!s);
  // An image or a piece of markup is changed where the selectors point; what it looked like before is not looked for.
  if (edit.isImage === true || type === 'image' || edit.isHtml === true || type === 'html') return selectors.length ? { selectors: [...new Set(selectors)], texts: [] } : null;
  const regex = edit.isRegex === true;
  const find = plainText(str(edit.find), regex);
  if (!selectors.length && !find) return null;
  const replace = plainText(str(edit.replace), regex);
  return { selectors: [...new Set(selectors)], texts: find ? [...new Set([find, ...(replace ? [replace] : [])])] : [] };
}

const keyOf = (parts: TargetPart[]) =>
  createHash('sha1').update(JSON.stringify(parts.map((p) => ({ selectors: [...p.selectors].sort(), texts: [...p.texts].sort() })).map((p) => JSON.stringify(p)).sort())).digest('hex').slice(0, 8);

/**
 * The parts each live test of a reading aims at, by the tool's id of the test: only tests whose every version but the
 * control changes nothing but text and images, each where its selectors (or its text) say. Every other test is left out.
 */
export function targetsOf(reading: Pick<AbReading, 'tool' | 'config'> | null | undefined): Map<string, TestTargets> {
  const out = new Map<string, TestTargets>();
  if (!reading || reading.tool !== 'intelligems' || !isObj(reading.config)) return out;
  const c = reading.config;
  const edits = objs(c.onsiteEdits).filter((x) => x.skip !== true);
  const scripts = objs(c.onsiteInjections).filter((x) => x.skip !== true);
  const redirects = objs(c.redirects).filter((x) => x.skip !== true);
  for (const exp of objs(c.experiences)) {
    const id = str(exp.id);
    if (!id) continue;
    const versions = objs(c.variations).filter((v) => v.experienceId === id && v.isControl !== true);
    const parts: TargetPart[] = [];
    let told = versions.length > 0;
    for (const v of versions) {
      if (scripts.some((x) => x.variationId === v.id) || redirects.some((x) => x.variationId === v.id)) told = false;
      for (const edit of edits.filter((x) => x.variationId === v.id)) {
        const part = partOf(edit);
        if (part) parts.push(part);
        else told = false;
      }
      if (!told) break;
    }
    if (told && parts.length) out.set(id, { key: keyOf(parts), parts });
  }
  return out;
}

/**
 * Looks for each part on the page, in the browser (page.evaluate: nothing from outside this function). A part is there
 * when one of its selectors matches and, for a text, one of its texts is in what matched; with no selector, in the page.
 */
export function findTargets(parts: TargetPart[]): TargetSeen[] {
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
  return parts.map((part): TargetSeen => {
    let found: Element[] = [];
    let unreadable = false;
    if (part.selectors.length) {
      for (const selector of part.selectors) {
        try {
          found = found.concat(Array.from(document.querySelectorAll(selector)));
        } catch {
          unreadable = true;
        }
      }
      if (!found.length) return unreadable ? 'unknown' : 'missing';
    } else {
      found = [document.body];
    }
    const texts = part.texts.map(squash).filter(Boolean);
    if (!texts.length) return 'found';
    return found.some((el) => texts.some((t) => squash(el.textContent ?? '').includes(t))) ? 'found' : unreadable ? 'unknown' : 'missing';
  });
}

/** A test is broken at a width when every part it aims at was looked for and none is there. */
export const goneAll = (seen: readonly TargetSeen[]): boolean => seen.length > 0 && seen.every((s) => s === 'missing');

/**
 * The parts of every test the reading can tell, looked for on the page, by the tool's id of the test. `look` runs
 * findTargets in the page; a failure leaves every test out.
 */
export async function lookForTargets(reading: Pick<AbReading, 'tool' | 'config'> | null, look: (parts: TargetPart[]) => Promise<TargetSeen[]>): Promise<Record<string, TargetCheck>> {
  const tests = [...targetsOf(reading)];
  if (!tests.length) return {};
  const seen = await look(tests.flatMap(([, t]) => t.parts)).catch(() => null);
  if (!seen || seen.length !== tests.reduce((n, [, t]) => n + t.parts.length, 0)) return {};
  const out: Record<string, TargetCheck> = {};
  let at = 0;
  for (const [id, t] of tests) {
    out[id] = { key: t.key, gone: goneAll(seen.slice(at, at + t.parts.length)) };
    at += t.parts.length;
  }
  return out;
}

/** Two widths' findings as one: broken only where it was broken at both (the key is the newer width's). */
export const bothWidths = (before: TargetCheck | undefined, now: TargetCheck): TargetCheck => ({ key: now.key, gone: (before ? before.gone : true) && now.gone });

/** Whole days from one UTC day (YYYY-MM-DD) to another. */
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** At most this many selectors a test: a stylesheet pasted whole would name every part of the page. */
export const AIM_SELECTORS_MAX = 60;

/** A selector that says where on the page: not the page itself, not every element, not an at-rule's own words. */
const placed = (s: string): boolean => !!s && s.length <= 300 && !/^(?:html|body|:root|\*)$/i.test(s) && !/^(?:@|from$|to$|\d+(?:\.\d+)?%$)/i.test(s);

/**
 * A selector as the page can be asked for it: without the pseudo-elements and states no element ever matches when
 * looked for (".card::after" is ".card", ".btn:hover" is ".btn"), and without a combinator left hanging by that.
 */
const findable = (s: string): string =>
  norm(s.replace(/::[a-z-]+(?:\([^)]*\))?/gi, '').replace(/:(?:before|after|first-line|first-letter|hover|active|visited|focus(?:-visible|-within)?)(?![\w-])/gi, '')).replace(/\s*[>+~]$/, '');

/**
 * The parts of the page a test's versions name, as CSS selectors: the rules of the styles its versions add (a test
 * that hides a badge with `#badge { display: none }` names #badge) and where its edits look. For choosing which
 * block of the page the test changes (src/ab-pin.ts Hints.selectors): only a hint, never a verdict, so every test
 * counts here, whatever else it does. Alyahealth, 21 Dec 2026: a test that hides the frames of a doctor-endorsement
 * widget changed no text or picture of the page, and its own styles were the one thing that said where it shows.
 */
export function aimSelectors(reading: Pick<AbReading, 'tool' | 'config'> | null | undefined, experimentId: string): string[] {
  if (!reading || reading.tool !== 'intelligems' || !isObj(reading.config)) return [];
  const c = reading.config;
  const versions = new Set(objs(c.variations).filter((v) => v.experienceId === experimentId).map((v) => v.id));
  const mine = (key: string) => objs(c[key]).filter((x) => x.skip !== true && versions.has(x.variationId));
  const out = new Set<string>();
  for (const inj of mine('onsiteInjections')) {
    const css = (str(inj.customCss) ?? str(inj.css) ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const rule of css.matchAll(/([^{}]+)\{[^{}]*\}/g)) for (const s of rule[1].split(',').map(findable)) if (placed(s)) out.add(s);
  }
  for (const edit of mine('onsiteEdits')) {
    for (const s of (Array.isArray(edit.querySelectors) ? edit.querySelectors : []).map(str)) if (s && placed(findable(s))) out.add(findable(s));
  }
  return [...out].slice(0, AIM_SELECTORS_MAX);
}
