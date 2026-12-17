// Pictures of each version of a store's A/B test, made in our own browser (A/B test tracking, phase 2).
//
// A content test often ships every version in the page and lets the variation add one class to <html>
// that the page's own CSS reads: Sisterly's headline test has both headlines in its home page, and
// html.ig-h1-b hides the first and shows the second. Such a test can be shown either way without
// asking the store for anything. While a page is captured, after every block's picture is on disk,
// this puts one version's classes on the page already open, takes a picture of each block that
// changed, does the same for the next version, and puts the page back as it was:
//
//   - no second visit and no request of ours: the tool's script is the one the page loaded anyway,
//     read from the browser (watchTestScripts), never fetched again and never run again;
//   - nothing pressed, typed or sent, so the pictures add nothing to the test's numbers (the capture's
//     own page load is dealt a version like any visit's, and its reports of the visit are blocked:
//     src/ab-guard.ts);
//   - only tests that are live for shoppers (not in preview), of the one type the app may show here
//     (content), on this page and this kind of device, whose every version is nothing but classes on
//     <html> or <body>. A version that runs its own code, edits the page or swaps an image needs the
//     tool itself (docs/AB-PINNING.md): left alone here, and pictured only when ab-capture is asked to
//     pin it (AB-09, src/ab-pin.ts). Other tools wait for a reader (AB-13) and their own AB-08 check.
//
// The pictures go in the manifest (abVersions, web/src/contracts/manifest.ts) and, through the image
// pipeline and the importer, to ab_version_shots (platform migration 0033). The app shows them only
// through the view ab_version_shots_shown, which keeps the tests' display rules. The bot page says the
// crawler does this (docs/bot-page.md; released together, BOT_VERSION 0.9).
import type { Page, Response } from 'playwright';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { AbExperiment, AbPageRule, AbReading } from '../web/src/contracts/ab-tests.js';
import { readIntelligems } from './ab-intelligems.js';
import { hidePinned, restorePinned } from './page-script.js';

type ViewportName = 'desktop' | 'mobile';

/** One picture of one version (ManifestAbVersion in web/src/contracts/manifest.ts; src/contract-check.ts). */
export type CrawlerAbVersion = {
  tool: 'intelligems';
  experimentId: string;
  variationId: string;
  viewport: ViewportName;
  ref: string;
  captured: boolean;
  file: string | null;
  width: number;
  height: number;
  text: string;
  error?: string;
};

/** The most one page and viewport gets: tests, versions of a test, blocks a test changes, and time. */
export const AB_VERSION_LIMITS = { tests: 2, variations: 4, blocks: 2, ms: 25_000 };

/** Intelligems' scripts, as the page loads them (src/ab-intelligems.ts findIntelligemsScript). */
const INTELLIGEMS_SCRIPT = /^https?:\/\/cdn\.intelligems\.io\/[^?#]+\.js(?:[?#]|$)/i;
const MAX_SCRIPTS = 6;

export type TestScript = { url: string; body: string };

/**
 * Keeps the body of every testing-tool script the page loads, as the browser received it. Call before the
 * page is opened; the returned function stops watching and hands over what was kept. Nothing is requested.
 */
export function watchTestScripts(page: Page): () => Promise<TestScript[]> {
  const kept: Promise<TestScript | null>[] = [];
  const onResponse = (r: Response) => {
    if (kept.length >= MAX_SCRIPTS || !INTELLIGEMS_SCRIPT.test(r.url()) || r.status() >= 400) return;
    kept.push(r.text().then((body) => ({ url: r.url(), body }), () => null));
  };
  page.on('response', onResponse);
  return async () => {
    page.off('response', onResponse);
    return (await Promise.all(kept)).filter((s): s is TestScript => s !== null);
  };
}

/** The configuration in the scripts, read as the tests pass reads it: the bundle first. Null when none holds one. */
export function readTests(scripts: TestScript[]): AbReading | null {
  const ordered = [...scripts].sort((a, b) => Number(/\/bundle\.js(?:[?#]|$)/.test(b.url)) - Number(/\/bundle\.js(?:[?#]|$)/.test(a.url)));
  for (const s of ordered) {
    const reading = readIntelligems({ script: s.body, scriptUrl: s.url });
    if (reading) return reading;
  }
  return null;
}

type ClassOn = { on: 'html' | 'body'; className: string };
export type VersionPlan = {
  experimentId: string;
  variations: { id: string; name: string; control: boolean; classes: ClassOn[] }[];
};

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') || '/' : p || '/');
const NEGATIVE = new Set(['not-equals', 'not-contains', 'not-starts-with', 'not-ends-with']);

/** Whether one page rule holds for the address: true, false, or null when the address cannot tell. */
function ruleHolds(rule: AbPageRule, url: URL): boolean | null {
  let subject: string, value: string;
  if (rule.on === 'path') {
    subject = trimSlash(url.pathname.toLowerCase());
    // A path rule given as a whole address (Ilia's shade finder, 7 Dec 2026): its path.
    value = rule.value.trim().toLowerCase().replace(/^https?:\/\/[^/]+/, '');
    if (rule.match === 'equals' || rule.match === 'not-equals') value = trimSlash(value.replace(/[?#].*$/, ''));
  } else if (rule.on === 'url') {
    const plain = (u: string) => u.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
    subject = plain(url.href);
    value = plain(rule.value);
  } else {
    return null; // chosen products, visitors from certain links, a rule of the tool's own: the address cannot tell
  }
  let holds: boolean;
  switch (rule.match) {
    case 'equals': case 'not-equals': holds = subject === value; break;
    case 'contains': case 'not-contains': holds = value !== '' && subject.includes(value); break;
    case 'starts-with': holds = subject.startsWith(value); break;
    case 'ends-with': holds = subject.endsWith(value); break;
    case 'not-starts-with': holds = value !== '' && subject.startsWith(value); break;
    case 'not-ends-with': holds = value !== '' && subject.endsWith(value); break;
    default: return null; // a pattern from a store's configuration is never run
  }
  return NEGATIVE.has(rule.match) ? !holds : holds;
}

/**
 * Whether the test runs on this page, as web/src/lib/ab-tests.ts pageMatch reads the rules (any one rule,
 * a "not" rule leaves its pages out), but certain only: a version is pictured only where shoppers see it.
 */
export function runsHere(rules: AbPageRule[], pageUrl: string): boolean {
  if (!rules.length) return true;
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return false;
  }
  let hit = false;
  // A rule of the tool's own with nothing in it (Intelligems writes one between a test's address rules, as
  // Negative Underwear's product page test on 7 Dec 2026) says nothing either way.
  rules = rules.filter((r) => !(r.on === 'other' && !r.value.trim()));
  if (!rules.length) return true;
  for (const rule of rules) {
    const holds = ruleHolds(rule, url);
    if (holds === null) return false;
    if (NEGATIVE.has(rule.match)) {
      if (!holds) return false;
    } else if (holds) hit = true;
  }
  return hit || rules.every((r) => NEGATIVE.has(r.match));
}

/**
 * Whether a test's versions can be shown by their classes alone, wherever it runs: its plan, or a few words on
 * why not. Whether it is live, of the one type shown, on this page and this kind of device is versionPlans' to
 * say; src/ab-capture-plan.ts asks this alone, to know which tests a capture could picture somewhere.
 */
export function classPlan(e: AbExperiment): { plan: VersionPlan } | { note: string } {
  if (e.variations.length < 2 || e.variations.length > AB_VERSION_LIMITS.variations) return { note: `a test with ${e.variations.length} version(s) left alone` };
  const variations = e.variations.map((v) => ({
    id: v.id,
    name: v.name,
    control: v.control,
    classes: v.changes.flatMap((c) => (c.kind === 'class' ? [{ on: c.on, className: c.className }] : [])),
    other: v.changes.some((c) => c.kind !== 'class'),
  }));
  if (variations.some((v) => v.other)) return { note: 'a test that needs the tool to show its versions left alone' };
  const keys = variations.map((v) => v.classes.map((c) => `${c.on}.${c.className}`).sort().join(' '));
  if (new Set(keys).size !== keys.length || !variations.some((v) => v.classes.length)) return { note: 'a test whose versions its classes cannot tell apart left alone' };
  return { plan: { experimentId: e.id, variations: variations.map(({ other: _other, ...v }) => v) } };
}

/**
 * The tests whose versions can be shown here by their classes alone, and a few words for each one that
 * cannot. Prices, shipping and offers are never pictured, nor a test in preview.
 */
export function versionPlans(reading: AbReading, vp: ViewportName, pageUrl: string): { plans: VersionPlan[]; notes: string[] } {
  const plans: VersionPlan[] = [];
  const notes: string[] = [];
  for (const e of reading.experiments) {
    if (e.preview || e.type !== 'content' || !runsHere(e.pages, pageUrl)) continue;
    const devices = e.audience.devices.map((d) => d.toLowerCase());
    if (devices.length && !devices.includes(vp)) continue;
    const r = classPlan(e);
    if ('note' in r) notes.push(r.note);
    else plans.push(r.plan);
  }
  if (plans.length > AB_VERSION_LIMITS.tests) notes.push(`${plans.length - AB_VERSION_LIMITS.tests} more test(s) left for another day`);
  return { plans: plans.slice(0, AB_VERSION_LIMITS.tests), notes };
}

/** Every class a test's versions use, once. */
export function testClasses(plan: VersionPlan): ClassOn[] {
  const seen = new Set<string>();
  return plan.variations.flatMap((v) => v.classes).filter((c) => !seen.has(`${c.on}.${c.className}`) && !!seen.add(`${c.on}.${c.className}`));
}

/**
 * Which version the page showed before we touched it, from the classes on <html> and <body>: the version
 * whose classes are all there (the one with most, when several are), or the one without classes when
 * none of the test's classes is there. Null when it cannot tell.
 */
export function versionOnPage(plan: VersionPlan, classes: { html: string[]; body: string[] }): number | null {
  const has = (c: ClassOn) => classes[c.on].includes(c.className);
  const present = testClasses(plan).filter(has);
  if (!present.length) {
    const bare = plan.variations.flatMap((v, i) => (v.classes.length ? [] : [i]));
    return bare.length === 1 ? bare[0] : null;
  }
  const full = plan.variations.flatMap((v, i) => (v.classes.length && v.classes.every(has) ? [i] : []));
  if (!full.length) return null;
  const most = Math.max(...full.map((i) => plan.variations[i].classes.length));
  const best = full.filter((i) => plan.variations[i].classes.length === most);
  return best.length === 1 && present.length === most ? best[0] : null;
}

/** A short, stable name for a test in a file name: the tool's id is not spelled out in a picture's address. */
export const testKey = (experimentId: string) => createHash('sha1').update(experimentId).digest('hex').slice(0, 8);

// ---- In the page (shipped to the browser with page.evaluate: self-contained) ----

function readClassLists(): { html: string[]; body: string[] } {
  return { html: Array.from(document.documentElement.classList), body: Array.from(document.body?.classList ?? []) };
}

/** Takes every class of the test off <html> and <body>, then puts one version's on. True when the page kept them so. */
function setVersion(arg: { all: ClassOn[]; on: ClassOn[] }): boolean {
  const el = (on: 'html' | 'body') => (on === 'body' ? document.body : document.documentElement);
  for (const c of arg.all) el(c.on)?.classList.remove(c.className);
  for (const c of arg.on) el(c.on)?.classList.add(c.className);
  return arg.all.every((c) => Boolean(el(c.on)?.classList.contains(c.className)) === arg.on.some((o) => o.on === c.on && o.className === c.className));
}

/** What a block shows, as far as a version can change it: its visible text, its visible pictures, its height. */
function blockLooks(refs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const ref of refs) {
    const el = document.querySelector<HTMLElement>(`[data-secref="${ref}"]`);
    if (!el) continue;
    const pictures = Array.from(el.querySelectorAll('img'))
      .filter((img) => {
        const r = img.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(img).visibility !== 'hidden';
      })
      .map((img) => img.currentSrc || img.src)
      .join(' ');
    out[ref] = `${(el.innerText || '').replace(/\s+/g, ' ').trim()}\n${pictures}\n${Math.round(el.getBoundingClientRect().height)}`;
  }
  return out;
}

// ---- The step ----

export type VersionsInput = {
  vp: ViewportName;
  pageDir: string;
  quality: number;
  /** The page's own blocks that have a picture, in page order, still marked with data-secref. */
  blocks: { ref: string; index: number }[];
  scripts: TestScript[];
  budgetMs?: number;
};

export type VersionsResult = { versions: CrawlerAbVersion[]; notes: string[] };

/**
 * A block's picture as the block loop takes it: nothing pinned on top, lazy pictures given a moment to load.
 * `rescan` looks for pinned layers again first: the block loop looked once, at its start, and a popup on a
 * timer opens later (sisterlylab.com's sign-up form covered the whole hero in both phone pictures). The pinned
 * versions (src/ab-pin-visit.ts) are taken the same way.
 */
export async function shoot(page: Page, ref: string, filePath: string, quality: number, rescan: boolean): Promise<{ width: number; height: number; text: string; error?: string }> {
  const loc = page.locator(`[data-secref="${ref}"]`).first();
  try {
    await page.evaluate(hidePinned, { ref, rescan }).catch(() => 0);
    await loc.scrollIntoViewIfNeeded({ timeout: 5_000 });
    await page
      .waitForFunction(
        (r) => {
          const el = document.querySelector(`[data-secref="${r}"]`);
          if (!el) return true;
          return Array.from(el.querySelectorAll('img')).every((img) => {
            const b = img.getBoundingClientRect();
            return b.width < 40 || b.height < 40 || img.complete;
          });
        },
        ref,
        { timeout: 3_000 },
      )
      .catch(() => {});
    await page.waitForTimeout(120);
    await loc.screenshot({ path: filePath, type: 'jpeg', quality, animations: 'disabled', timeout: 15_000 });
    if (!((await stat(filePath).catch(() => null))?.size || 0)) throw new Error('empty screenshot');
    const box = await loc.boundingBox();
    const text = await loc.evaluate((el) => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 400));
    return { width: Math.round(box?.width ?? 0), height: Math.round(box?.height ?? 0), text };
  } catch (e) {
    return { width: 0, height: 0, text: '', error: (e as Error).message.split('\n')[0] };
  }
}

/**
 * Pictures of each version of the page's tests (see the top of this file). Never throws, and always puts
 * the page back as it was: every class of a test as the tool left it, nothing pinned hidden.
 */
export async function renderVersions(page: Page, input: VersionsInput): Promise<VersionsResult> {
  const t0 = Date.now();
  const budget = input.budgetMs ?? AB_VERSION_LIMITS.ms;
  const reading = readTests(input.scripts);
  if (!reading) return { versions: [], notes: [] };
  const { plans, notes } = versionPlans(reading, input.vp, page.url());
  const versions: CrawlerAbVersion[] = [];
  if (!plans.length || !input.blocks.length) return { versions, notes };
  const original = await page.evaluate(readClassLists).catch(() => null);
  if (!original) return { versions, notes: [...notes, 'could not read the page'] };
  const refs = input.blocks.map((b) => b.ref);
  const indexOf = new Map(input.blocks.map((b) => [b.ref, b.index]));
  const touched: { all: ClassOn[]; on: ClassOn[] }[] = [];
  try {
    for (const plan of plans) {
      if (Date.now() - t0 > budget) {
        notes.push('out of time');
        break;
      }
      const all = testClasses(plan);
      const shown = versionOnPage(plan, original);
      touched.push({ all, on: all.filter((c) => original[c.on].includes(c.className)) });
      // What each version changes: the blocks that look different in one version from another.
      const looks: Record<string, string>[] = [];
      for (const v of plan.variations) {
        if (!(await page.evaluate(setVersion, { all, on: v.classes }))) break;
        looks.push(await page.evaluate(blockLooks, refs));
      }
      if (looks.length < plan.variations.length) {
        notes.push('a test whose page would not take its versions left alone');
        continue;
      }
      const changed = refs.filter((ref) => new Set(looks.map((l) => l[ref])).size > 1).slice(0, AB_VERSION_LIMITS.blocks);
      if (!changed.length) {
        notes.push('a test that changes no block of this page');
        continue;
      }
      await mkdir(path.join(input.pageDir, 'versions'), { recursive: true });
      const key = testKey(plan.experimentId);
      for (const [k, v] of plan.variations.entries()) {
        await page.evaluate(setVersion, { all, on: v.classes });
        // A new version may show text in another font or a picture not loaded yet.
        await page.waitForTimeout(200);
        // Pinned layers are looked for again once per version (one scan, at most eight a page), so a
        // popup that opened since is made transparent like any other. Nothing of it is pressed.
        let rescan = true;
        for (const ref of changed) {
          const file = `versions/${input.vp[0]}-${String(indexOf.get(ref)).padStart(2, '0')}-${key}-${k + 1}.jpg`;
          const shot = await shoot(page, ref, path.join(input.pageDir, file), input.quality, rescan);
          rescan = false;
          versions.push({
            tool: 'intelligems', experimentId: plan.experimentId, variationId: v.id, viewport: input.vp, ref, captured: shown === k,
            file: shot.error ? null : file, width: shot.width, height: shot.height, text: shot.text, ...(shot.error ? { error: shot.error } : {}),
          });
        }
      }
      const made = versions.filter((x) => x.experimentId === plan.experimentId && x.file).length;
      notes.push(`${made} picture(s) of ${plan.variations.length} versions, ${changed.length} block(s)${shown === null ? '' : `, the capture shows "${plan.variations[shown].name}"`}`);
    }
  } catch (e) {
    notes.push(`failed: ${(e as Error).message.split('\n')[0]}`);
  } finally {
    // The page as the tool left it, for whatever runs after (moments, clips).
    for (const t of touched) await page.evaluate(setVersion, t).catch(() => false);
    await page.evaluate(restorePinned).catch(() => {});
  }
  return { versions, notes };
}
