// The Intelligems reader (A/B test tracking brief, AB-02).
//
// Intelligems publishes a store's whole testing configuration to every visitor, inside
// the script the store's page loads:
//
//   <script type="module" src="https://cdn.intelligems.io/esm/<org>/bundle.js">
//   ... var kv=JSON.parse(`{"storeName":…,"buildId":…,"experiences":[…],"variations":[…],…}`) ...
//
// This finds that script on a page, takes the configuration out of it as text (nothing
// in the script is ever run) and turns it into the contract's shapes
// (web/src/contracts/ab-tests.ts):
//
//   experiences              the experiments: id, type, in preview or not. "personalization"
//                            entries are not tests and are left out.
//   variations               name, control or not, share of traffic
//   audiences                who takes part: countries, devices, other rules in plain words
//   experiencePageTargeting  on which pages
//   onsiteInjections,        what each variation changes, where that is readable
//   onsiteEdits, redirects
//   exclusionGroups          ids of experiments that are not live any more, or not yet,
//                            with the group's name: a store's testing history leaves traces
//
// And from the page itself: a content test often ships both versions in the page and
// lets the variation add one class to <html> (Sisterly's headline test does). The
// page's own CSS then says which version that class shows, so the text of both
// versions is read from the page, with no second visit.
import * as cheerio from './cheerio-lite.js'; // cheerio's fixed parts, until cheerio releases on them (BLIMP-99)
import type { AbAudience, AbChange, AbExperiment, AbPageRule, AbReading, AbTestType, AbTrace, AbVariation } from '../web/src/contracts/ab-tests.js';
import { cleanText, configHash, cookStringLiteral, literalEnd, stripSecrets } from './ab-tools.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const objs = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];

/**
 * The address of the Intelligems script a page loads, or null. Store pages carry it in a
 * <script src>, sometimes as JSON with escaped slashes; the bundle is preferred over any
 * other file from the same host.
 */
export function findIntelligemsScript(html: string, pageUrl: string): string | null {
  const found: string[] = [];
  const text = html.replace(/\\\//g, '/');
  for (const m of text.matchAll(/(?:https?:)?\/\/cdn\.intelligems\.io\/[^\s"'<>\\)]+?\.js\b[^\s"'<>\\)]*/gi)) {
    try {
      found.push(new URL(m[0], pageUrl).toString());
    } catch {
      // not an address
    }
  }
  return found.find((u) => /\/bundle\.js(?:$|\?)/.test(u)) ?? found[0] ?? null;
}

/** True for a parsed object that has the shape of an Intelligems configuration. */
function looksLikeConfig(v: unknown): v is Obj {
  return isObj(v) && Array.isArray(v.experiences) && Array.isArray(v.variations);
}

/**
 * The configuration inside an Intelligems script, parsed, or null when there is none.
 * It is a JSON.parse(`...`) of a string literal today; every such literal is tried, so
 * the order of its keys or the variable's name may change without breaking this. A plain
 * object literal starting {"storeName" is accepted too.
 */
export function extractIntelligemsConfig(script: string): Obj | null {
  for (const m of script.matchAll(/JSON\.parse\(\s*([`'"])\{/g)) {
    const open = (m.index ?? 0) + m[0].length - 2;
    const end = literalEnd(script, open);
    if (end < 0) continue;
    const quote = script[open] as '`' | "'" | '"';
    const text = cookStringLiteral(script.slice(open + 1, end), quote);
    if (!text || !text.includes('"experiences"')) continue;
    try {
      const v = JSON.parse(text);
      if (looksLikeConfig(v)) return v;
    } catch {
      // not this one
    }
  }
  const at = script.indexOf('{"storeName"');
  if (at >= 0) {
    const text = objectLiteralAt(script, at);
    try {
      const v = text ? JSON.parse(text) : null;
      if (looksLikeConfig(v)) return v;
    } catch {
      // not JSON
    }
  }
  return null;
}

/** The JSON object literal that starts at `at`, by matching braces outside strings. */
function objectLiteralAt(src: string, at: number): string | null {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      i = literalEnd(src, i);
      if (i < 0) return null;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  return null;
}

/**
 * The kind of test. Price first, then shipping, then offers: those are held back from
 * every screen (brief, "What we show"), so a test that is several kinds at once is
 * recorded as the most sensitive of them.
 */
export function intelligemsType(exp: Obj, redirects: Obj[]): AbTestType {
  const flags = isObj(exp.testTypes) ? exp.testTypes : {};
  const on = (...names: string[]) => names.some((n) => flags[n] === true);
  const type = str(exp.type)?.toLowerCase() ?? '';
  if (on('hasTestPricing') || /pric/.test(type)) return 'price';
  if (on('hasTestShipping') || /shipping/.test(type)) return 'shipping';
  if (on('hasTestCampaign', 'hasTestOnsiteUpsell', 'hasTestCheckoutBlocks', 'hasTestPostPurchase') || /offer|campaign|upsell|checkout|purchase/.test(type)) return 'offer';
  if (on('hasTestContentTheme', 'hasTestContentTemplate') || /theme|template/.test(type) || redirects.some((r) => r.isThemeTest === true || r.isTemplateTest === true)) return 'theme';
  if (on('hasTestContentUrl') || /url|redirect|split/.test(type) || redirects.length > 0) return 'redirect';
  if (on('hasTestContent', 'hasTestContentOnsite', 'hasTestContentAdvanced', 'hasTestOnsiteInjections') || type.startsWith('content')) return 'content';
  return 'unknown';
}

const MATCH: Record<string, string> = {
  equals: 'equals', matchesexactly: 'equals', is: 'equals', none: 'equals',
  contains: 'contains', startswith: 'starts-with', endswith: 'ends-with',
  matchesregex: 'matches', regex: 'matches', notequals: 'not-equals', doesnotequal: 'not-equals',
  notcontains: 'not-contains', doesnotcontain: 'not-contains',
  // Gruns' menu test, 16 Dec 2026: every page but those under /a/.
  notstartswith: 'not-starts-with', doesnotstartwith: 'not-starts-with',
  notendswith: 'not-ends-with', doesnotendwith: 'not-ends-with',
};
const matchWord = (filter: unknown) => MATCH[(str(filter) ?? 'equals').toLowerCase().replace(/[^a-z]/g, '')] ?? (str(filter) ?? 'equals');

/** The queries of a filter or targeting rule: [{ key, value, filter, type }]. */
function queriesOf(rule: Obj): Obj[] {
  return objs(rule.expression).map((e) => (isObj(e.query) ? e.query : e)).filter(isObj);
}

function pagesOf(expId: string, config: Obj): AbPageRule[] {
  const pages: AbPageRule[] = [];
  for (const t of objs(config.experiencePageTargeting).filter((t) => t.experienceId === expId)) {
    for (const q of queriesOf(t)) {
      const value = str(q.value) ?? '';
      const type = (str(q.type) ?? '').toLowerCase();
      const on: AbPageRule['on'] = type === 'urlpath' || type === 'path' ? 'path' : type === 'url' ? 'url' : /query|param/.test(type) ? 'query' : 'other';
      pages.push({ on, match: matchWord(q.filter), value: on === 'query' && str(q.key) ? `${str(q.key)}=${value}` : value });
    }
  }
  if (objs(config.experienceProductTargeting).some((t) => t.experienceId === expId)) pages.push({ on: 'product', match: 'equals', value: 'chosen products' });
  return pages;
}

/**
 * The products a test runs on, as its product targeting lists them: Shopify's product ids (cocofloss's template test,
 * 14 Dec 2026: [{ query: { key: "productId", type: "productId", value: "4642248360030,…", filter: "includes" } }]).
 * Null for a test with no product targeting, one that leaves products out, or one whose list names no id.
 */
export function chosenProductIds(config: Obj, expId: string): string[] | null {
  const ids: string[] = [];
  for (const t of objs(config.experienceProductTargeting).filter((t) => t.experienceId === expId)) {
    for (const q of queriesOf(t)) {
      if (!/^productids?$/i.test(str(q.type) ?? str(q.key) ?? '')) return null;
      if (!/^(?:includes|equals|is|in)$/i.test(str(q.filter) ?? 'includes')) return null;
      ids.push(...String(q.value ?? '').split(',').map((v) => v.trim()).filter((v) => /^\d{1,20}$/.test(v)));
    }
  }
  return ids.length ? [...new Set(ids)] : null;
}

const DEVICE = /^(mobile|desktop|tablet)$/i;

/** One condition of an audience rule in plain words; cookies and custom scripts are named, never quoted. */
function conditionWords(q: Obj): string {
  const type = (str(q.type) ?? 'rule').toLowerCase();
  if (type === 'cookie') return 'a cookie rule';
  if (/jsexpression|javascript|custom/.test(type)) return 'a custom script rule';
  const what = type === 'utm' && str(q.key) ? `UTM ${str(q.key)!.replace(/^utm_/, '')}` : type === 'landingpage' ? 'landing page' : str(q.key) && type !== str(q.key)?.toLowerCase() ? `${type} ${str(q.key)}` : type;
  return cleanText(`${what} ${matchWord(q.filter).replace(/-/g, ' ')} ${str(q.value) ?? ''}`, 160);
}

/**
 * Who takes part. Intelligems runs an audience's filters in order: a filter whose action is
 * randomVariation puts the visitors it matches into the test; one that assigns a variation
 * shows those visitors that variation. Everyone else gets the else action: assigned to
 * one variation (usually the control, often left out of the results) or, with
 * randomVariation, into the test after all, in which case the filters limit nobody.
 */
function audienceOf(expId: string, config: Obj, variations: Obj[]): AbAudience {
  const out: AbAudience = { countries: [], excludedCountries: [], devices: [], rules: [] };
  const audience = objs(config.audiences).find((a) => a.experienceId === expId);
  if (!audience || audience.enabled === false) return out;
  const everyoneElseTakesPart = audience.elseAction === 'randomVariation';
  const nameOf = (id: unknown) => str(variations.find((v) => v.id === id)?.name) ?? 'one variation';
  for (const f of objs(audience.filters).sort((a, b) => (num(a.priority) ?? 0) - (num(b.priority) ?? 0))) {
    const action = str(f.action) ?? '';
    for (const q of queriesOf(f)) {
      const type = (str(q.type) ?? '').toLowerCase();
      const value = str(q.value);
      const negated = /^not|does ?not/i.test(str(q.filter) ?? '');
      if (action === 'randomVariation' && !everyoneElseTakesPart) {
        if (type === 'country' && value) (negated ? out.excludedCountries : out.countries).push(value.toUpperCase());
        else if (type === 'device' && value && DEVICE.test(value) && !negated) out.devices.push(value.toLowerCase());
        else out.rules.push(conditionWords(q));
      } else if (action === 'exclude' || action === 'excludeFromTest') {
        if (type === 'country' && value && !negated) out.excludedCountries.push(value.toUpperCase());
        else out.rules.push(`left out: ${conditionWords(q)}`);
      } else if (action !== 'randomVariation') {
        out.rules.push(`${conditionWords(q)}: always sees ${nameOf(f.variationId)}`);
      }
    }
  }
  return { countries: uniq(out.countries), excludedCountries: uniq(out.excludedCountries), devices: uniq(out.devices), rules: uniq(out.rules) };
}

/** Classes a script adds to <html> or <body>, and whether the script does anything else. */
export function classesAdded(js: string): { added: { on: 'html' | 'body'; className: string }[]; otherCode: boolean } {
  const added: { on: 'html' | 'body'; className: string }[] = [];
  const call = /(document\.documentElement|document\.body|document\.querySelector\(\s*['"`](html|body)['"`]\s*\))\.classList\.add\(([^)]*)\)\s*;?/g;
  const rest = js.replace(call, (_all, target: string, tag: string | undefined, args: string) => {
    const on = target.includes('body') || tag === 'body' ? 'body' : 'html';
    for (const a of args.matchAll(/['"`]([\w-]+)['"`]/g)) added.push({ on, className: a[1] });
    return '';
  });
  return { added, otherCode: rest.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').replace(/[\s;]/g, '').length > 0 };
}

/**
 * The text a page shows and hides when `className` is on its <html> (or <body>): from its
 * own CSS, rules like
 *   html.ig-h1-b .hero-h1-test__a { display: none; }    hidden by the variation
 *   html.ig-h1-b .hero-h1-test__b { display: inline; }  shown by the variation
 * and then the text of the elements those rules point at.
 */
export function textSwap($: cheerio.CheerioAPI, className: string, on: 'html' | 'body'): { from: string[]; to: string[] } {
  const css = $('style').map((_, el) => $(el).text()).get().join('\n');
  const cls = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const scope = on === 'body' ? '(?:body)?' : '(?:html|:root)?';
  // The class on <html> (or <body>), then a descendant: "html.x .a", ".x > .a", ":root.x .a".
  const head = new RegExp(`^${scope}(?:[.#][\\w-]+|\\[[^\\]]*\\])*\\.${cls}(?![\\w-])(?:[.#][\\w-]+|\\[[^\\]]*\\])*(?:\\s+|\\s*>\\s*)(.+)$`);
  const hidden: string[] = [];
  const shown: string[] = [];
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decl = rule[2].toLowerCase();
    const hides = /(?:^|;)\s*display\s*:\s*none\b|(?:^|;)\s*visibility\s*:\s*hidden\b/.test(decl);
    const shows = !hides && /(?:^|;)\s*display\s*:\s*[a-z-]+|(?:^|;)\s*visibility\s*:\s*visible\b/.test(decl);
    if (!hides && !shows) continue;
    for (const sel of rule[1].split(',')) {
      const m = sel.trim().match(head);
      if (m) (hides ? hidden : shown).push(m[1].trim());
    }
  }
  const textOf = (selectors: string[]) => {
    const out: string[] = [];
    for (const sel of uniq(selectors)) {
      try {
        $(sel).each((_, el) => {
          const t = cleanText($(el).text());
          if (t) out.push(t);
        });
      } catch {
        // a selector css-select does not understand
      }
    }
    return uniq(out);
  };
  return { from: textOf(hidden), to: textOf(shown) };
}

const stripTags = (html: string) => cleanText(cheerio.load(html).text());

/**
 * A template test's version, as Shopify's ?view= takes it: Intelligems names the template's file
 * ("page.biotic-5rw-v2.json"); the view is its name without the kind of page and the extension ("biotic-5rw-v2"), and
 * null for the kind's usual template ("index.json").
 */
export function templateView(file: unknown): string | null {
  if (typeof file !== 'string') return null;
  const name = file.trim().replace(/\.(?:json|liquid)$/i, '');
  const dot = name.indexOf('.');
  const view = dot >= 0 ? name.slice(dot + 1) : '';
  return /^[a-z0-9][a-z0-9_-]*$/i.test(view) ? view : null;
}

/** What one variation changes, where the configuration (or the page) says. */
function changesOf(variation: Obj, type: AbTestType, config: Obj, page: cheerio.CheerioAPI | null): AbChange[] {
  const changes: AbChange[] = [];
  const mine = (key: string) => objs(config[key]).filter((x) => x.variationId === variation.id && x.skip !== true);
  for (const inj of mine('onsiteInjections')) {
    const js = str(inj.customJs) ?? str(inj.javascript) ?? str(inj.js);
    if (js) {
      const { added, otherCode } = classesAdded(js);
      for (const a of added) {
        changes.push({ kind: 'class', on: a.on, className: a.className });
        const swap = page ? textSwap(page, a.className, a.on) : null;
        if (swap && (swap.from.length || swap.to.length)) changes.push({ kind: 'text', from: swap.from, to: swap.to });
      }
      if (otherCode) changes.push({ kind: 'script' });
    }
    if (str(inj.customCss) ?? str(inj.css)) changes.push({ kind: 'style' });
  }
  for (const edit of mine('onsiteEdits')) {
    const editType = (str(edit.onsiteEditType) ?? '').toLowerCase();
    const selector = Array.isArray(edit.querySelectors) ? str(edit.querySelectors[0]) : null;
    if (edit.isImage === true || editType === 'image') changes.push({ kind: 'image', from: str(edit.imageSearchUrl) ?? str(edit.find), to: str(edit.replace) ?? str(edit.imageUrl) });
    else if (editType === 'hide' || edit.remove === true) changes.push({ kind: 'hide', selector });
    else if (edit.isHtml === true || editType === 'html') {
      const to = str(edit.replace) ? stripTags(String(edit.replace)) : '';
      changes.push(to ? { kind: 'text', from: str(edit.find) ? [cleanText(String(edit.find))] : [], to: [to] } : { kind: 'other', note: 'changes part of the page' });
    } else if (str(edit.find) || str(edit.replace)) {
      changes.push({ kind: 'text', from: str(edit.find) ? [cleanText(String(edit.find))] : [], to: str(edit.replace) ? [cleanText(String(edit.replace))] : [] });
    }
  }
  for (const r of mine('redirects')) {
    if (r.isThemeTest === true) changes.push({ kind: 'theme', theme: str(objs(r.queryParams)[0]?.value) });
    else if (r.isTemplateTest === true) changes.push({ kind: 'template', template: str(r.templateType) ?? str(objs(r.queryParams)[0]?.value), view: templateView(objs(r.queryParams).find((q) => q.key === 'view')?.value) });
    else changes.push({ kind: 'redirect', from: str(r.originUrl), to: str(r.destinationUrl) });
  }
  if (variation.isControl !== true) {
    if (type === 'price') changes.push({ kind: 'price' });
    if (type === 'shipping') changes.push({ kind: 'shipping' });
    if (type === 'offer' || mine('offers').length) changes.push({ kind: 'offer' });
  }
  const seen = new Set<string>();
  return changes.filter((c) => !seen.has(JSON.stringify(c)) && !!seen.add(JSON.stringify(c)));
}

/**
 * Everything the configuration says, as the contract's reading. `html` is the page the
 * script was found on (for tests whose page holds both versions); without it the text of
 * those versions is left out and the rest is the same. Null when the script holds no
 * configuration.
 */
export function readIntelligems(input: { script: string; scriptUrl: string; html?: string | null }): AbReading | null {
  const found = extractIntelligemsConfig(input.script);
  if (!found) return null;
  const config = stripSecrets(found);
  const page = input.html ? cheerio.load(input.html) : null;
  const allVariations = objs(config.variations);
  const experiments: AbExperiment[] = [];
  for (const exp of objs(config.experiences)) {
    const id = str(exp.id);
    if (!id || str(exp.category) === 'personalization' || /^personali[sz]ation/.test(str(exp.type) ?? '')) continue;
    const variations = allVariations.filter((v) => v.experienceId === id);
    const ids = new Set(variations.map((v) => v.id));
    const type = intelligemsType(exp, objs(config.redirects).filter((r) => ids.has(r.variationId)));
    experiments.push({
      id,
      name: str(exp.name),
      type,
      toolType: str(exp.type),
      preview: exp.isPreview === true,
      pages: pagesOf(id, config),
      audience: audienceOf(id, config, variations),
      variations: variations.map((v): AbVariation => ({
        id: str(v.id) ?? '',
        name: str(v.name) ?? (v.isControl === true ? 'Control' : 'Variation'),
        control: v.isControl === true,
        share: num(v.percentage),
        changes: changesOf(v, type, config, page),
      })),
    });
  }
  const live = new Set(experiments.map((e) => e.id));
  const traces: AbTrace[] = [];
  for (const group of objs(config.exclusionGroups)) {
    for (const entity of objs(group.exclusionGroupEntities)) {
      const id = str(entity.experienceId);
      if (id && !live.has(id) && !traces.some((t) => t.id === id)) traces.push({ id, group: str(group.name) });
    }
  }
  const build = config.buildId;
  return {
    tool: 'intelligems',
    build: typeof build === 'number' || typeof build === 'string' ? String(build) : null,
    scriptUrl: input.scriptUrl,
    configHash: configHash(config),
    config,
    experiments,
    traces,
  };
}
