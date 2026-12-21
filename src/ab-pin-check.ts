// Checks pinned versions (AB-09: src/ab-pin.ts, src/ab-pin-visit.ts) end to end, through the capture itself
// (src/capture-page.ts capturePage with abPin), on a local store with a fake Intelligems script. No network: the
// browser's only way out is a local proxy that serves the fake store (http://shop.test) and the fake script, writes
// down every request and every connection it is asked for, and refuses anything else, so "left the browser" is
// measured. The browser cannot look up any host either. The robots.txt and pacing of src/polite.ts are those of one
// of our own sites, so nothing is fetched for them, and the private-address guard is off (the proxy is local).
//
// The fake script does what Intelligems' does, as far as pinning goes (docs/AB-PINNING.md): it reads ig-preview and
// igTg from the address, keeps them in session storage, takes igTg out of the address, deals a version (the one igTg
// names, or the visitor's), applies the version's text edits and scripts, adds a preview widget in preview mode, and
// reports the page view three ways (fetch, a fetch kept alive, a beacon) with preview "true" or "false". Variants of it
// ignore ig-preview, or have no word of either parameter.
//   npm run ab-pin-check
process.env.CRAWLER_ALLOW_PRIVATE = '1';

import { chromium, type Browser } from 'playwright';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import type { Manifest } from '../web/src/contracts/manifest.js';
import type { AbExperiment } from '../web/src/contracts/ab-tests.js';
import { blockTestReports } from './ab-guard.js';
import { PinRun, previewBarFlagLines, previewReportLines, surveyLines } from './ab-pin.js';
import { TARGET_GONE } from './ab-targets.js';
import { capturePage, DEFAULT_CAPTURE, type CaptureOptions, type PageResult } from './capture-page.js';
import { Politeness } from './polite.js';

const ORIGIN = 'http://shop.test';
const TOOL = 'http://cdn.intelligems.io/esm/0a1b2c3d4e5f/bundle.js';
const REPORT = 'https://api.intelligems.io/v3/track';
const DIR = path.resolve('_tmp/ab-pin-check');
const results: { name: string; ok: boolean; said: string }[] = [];
const note = (name: string, ok: boolean, said: string) => {
  results.push({ name, ok, said });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} -> ${said}`);
};

// ---- The fake store and its fake testing tool ----

type Edit = { selector: string; find: string; replace: string };
type Exp = {
  id: string;
  versions: { id: string; name: string; edit?: Edit; js?: string; css?: string }[];
  devices?: string[];
  /** The version a visitor is dealt; in preview, "opposite" deals the other version from the one pinned (another test dealt again). */
  dealt: { ordinary: number; preview?: 'opposite' };
};

/** An Intelligems configuration for these tests, as src/ab-intelligems.ts reads one. */
function config(exps: Exp[]) {
  return {
    storeName: 'shop.myshopify.com', buildId: 1,
    experiences: exps.map((e) => ({ id: e.id, isPreview: false, type: 'content/onsiteEdits', category: 'experiment', testTypes: { hasTestPricing: false, hasTestCampaign: false } })),
    variations: exps.flatMap((e) => e.versions.map((v, i) => ({ id: v.id, experienceId: e.id, name: v.name, percentage: 50, isControl: i === 0 }))),
    onsiteEdits: exps.flatMap((e) => e.versions.flatMap((v) => (v.edit ? [{ id: `ed-${v.id}`, variationId: v.id, onsiteEditType: 'text', querySelectors: [v.edit.selector], find: v.edit.find, replace: v.edit.replace }] : []))),
    onsiteInjections: exps.flatMap((e) => e.versions.flatMap((v) => (v.js || v.css ? [{ id: `in-${v.id}`, variationId: v.id, ...(v.js ? { customJs: v.js } : {}), ...(v.css ? { customCss: v.css } : {}) }] : []))),
    audiences: exps.flatMap((e) => (e.devices ? [{ experienceId: e.id, enabled: true, elseAction: 'assignVariation', filters: e.devices.map((d, i) => ({ id: `f${i}`, priority: i, action: 'randomVariation', expression: [{ query: { key: 'device', value: d, filter: 'equals', type: 'device' } }] })) }] : [])),
    experiencePageTargeting: [], experienceProductTargeting: [], redirects: [], offers: [], exclusionGroups: [],
  };
}

/** Applies a test's version: its text edits, then its scripts. */
const APPLY = `
  function versionsOf(e) { return kv.variations.filter(function (v) { return v.experienceId === e.id; }); }
  function apply(e, i) {
    var v = versionsOf(e)[i];
    if (!v) return;
    kv.onsiteEdits.filter(function (x) { return x.variationId === v.id; }).forEach(function (ed) {
      document.querySelectorAll(ed.querySelectors[0]).forEach(function (el) { if (el.textContent.indexOf(ed.find) >= 0) el.textContent = el.textContent.replace(ed.find, ed.replace); });
    });
    kv.onsiteInjections.filter(function (x) { return x.variationId === v.id; }).forEach(function (inj) {
      if (inj.customJs) new Function(inj.customJs)();
      if (inj.customCss) { var st = document.createElement('style'); st.textContent = inj.customCss; document.head.appendChild(st); }
    });
  }`;

/** The page view, reported three ways, a moment after the page is up. */
const reports = (detail: string) => `
  setTimeout(function () {
    var body = JSON.stringify({ Detail: ${detail} });
    fetch('${REPORT}', { method: 'POST', body: body }).catch(function () {});
    fetch('${REPORT}', { method: 'POST', body: body, keepalive: true }).catch(function () {});
    navigator.sendBeacon('${REPORT}', body);
  }, 200);`;

/** The fake script. ignorePreview: it reads igTg alone and never enters preview mode. noStrings: a build with no word of either parameter, and no preview mark. */
/**
 * The fake tool's script. widget: 'none' draws no preview bar (as the first real run found, 9 Dec 2026), 'stubborn'
 * one that will not hide (an inline !important), 'late' one that only arrives once the page is being made ready for
 * its pictures (when the people blur's style sheet goes in, after the first look for a bar). bubble: a store's chat
 * button named like a preview, small and fixed, only in a preview (Magic Mind's, 9 Dec 2026). keepParam: the script
 * leaves igTg in the address (Aurabora's, 9 Dec 2026). video: a video named like a preview, far down the page, under a
 * new number on each load (Act + Acre's YouTube video, 10 Dec 2026), on 'every' load or only in a 'preview'.
 */
function toolScript(exps: Exp[], variant: { ignorePreview?: boolean; noStrings?: boolean; widgetId?: string; widget?: 'none' | 'stubborn' | 'late'; extra?: keyof typeof EXTRA; namedSection?: boolean; bubble?: boolean; keepParam?: boolean; video?: 'every' | 'preview' } = {}): string {
  const json = JSON.stringify(config(exps)).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  const deal = JSON.stringify(Object.fromEntries(exps.map((e) => [e.id, e.dealt])));
  const head = `var kv=JSON.parse(\`${json}\`);\nvar deal=${deal};${APPLY}`;
  if (variant.noStrings) {
    return `${head}
  kv.experiences.forEach(function (e) { apply(e, deal[e.id].ordinary); });
  ${reports("{ eventType: 'page_view' }")}`;
  }
  return `${head}
  var q = new URLSearchParams(location.search);
  var asked = q.get('ig-preview'), forced = q.get('igTg');
  if (asked && ${variant.ignorePreview ? 'false' : 'true'}) sessionStorage.setItem('ig-preview-on', asked);
  if (forced) {
    sessionStorage.setItem('ig-forced', forced);
    q.delete('igTg');
    if (${variant.keepParam ? 'false' : 'true'}) history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q.toString() : ''));
  }
  var inPreview = !!sessionStorage.getItem('ig-preview-on');
  var forcedId = sessionStorage.getItem('ig-forced');
  var pinnedAt = 0;
  kv.experiences.forEach(function (e) { var i = versionsOf(e).findIndex(function (v) { return v.id === forcedId; }); if (i >= 0) pinnedAt = i; });
  kv.experiences.forEach(function (e) {
    var at = versionsOf(e).findIndex(function (v) { return v.id === forcedId; });
    if (at < 0) at = inPreview && deal[e.id].preview === 'opposite' ? 1 - pinnedAt : deal[e.id].ordinary;
    apply(e, at);
  });
  var mode = '${variant.widget ?? 'now'}';
  var show = function () {
    // Over the promotion, so a picture of it would show the widget if it were not hidden.
    var w = document.createElement('div');
    w.id = '${variant.widgetId ?? 'ig-preview-widget'}';
    w.textContent = 'Intelligems preview';
    var box = document.getElementById('promo-section').getBoundingClientRect();
    w.style.cssText = 'position:absolute;left:0;right:0;top:' + (box.top + scrollY) + 'px;height:' + box.height + 'px;background:#ff0000;color:#fff;z-index:99999;font:30px sans-serif' + (mode === 'stubborn' ? ';display:block !important' : '');
    document.body.append(w);
  };
  if (inPreview && mode === 'late') {
    new MutationObserver(function (ms, o) {
      if (Array.from(document.querySelectorAll('style')).some(function (s) { return (s.textContent || '').indexOf('data-blimp-blur') >= 0; })) { o.disconnect(); show(); }
    }).observe(document.head, { childList: true });
  } else if (inPreview && mode !== 'none') show();
  if (inPreview && ${variant.bubble ? 'true' : 'false'}) {
    var b = document.createElement('div');
    b.id = 'shop-chat-preview';
    b.style.cssText = 'position:fixed;right:24px;bottom:24px;width:90px;height:90px;border-radius:45px;background:#333;z-index:9999';
    document.body.append(b);
  }
  if (${variant.video === 'every' ? 'true' : variant.video === 'preview' ? 'inPreview' : 'false'}) {
    var v = document.createElement('div');
    v.id = 'youtube-' + Math.floor(1000 + Math.random() * 9000);
    v.className = 'video-preview';
    v.style.cssText = 'position:absolute;left:15px;width:70%;height:203px;background:#222;top:' + (innerHeight + 600) + 'px';
    document.body.append(v);
  }
  // In the page's flow, named like the tool, and only in the preview (as Gruns' buy box, 9 Dec 2026): the page's own.
  if (inPreview && ${variant.namedSection ? 'true' : 'false'}) {
    var s = document.createElement('div');
    s.className = 'ig-section';
    s.textContent = 'New buy box';
    s.style.cssText = 'padding:40px;background:#fde8e8;min-height:200px';
    document.body.append(s);
  }
  ${reports("{ eventType: 'page_view', preview: inPreview ? 'true' : 'false' }")}${variant.extra ? EXTRA[variant.extra] : ''}`;
}

const section = (key: string, body: string, style: string) => `<div id="shopify-section-template--1__${key}" class="shopify-section section-${key}">${body.replace('<section', `<section style="${style}"`)}</div>`;
const STORE = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shop test</title>
<script type="module" src="${TOOL}"></script><style>body{margin:0;font:18px sans-serif} h1,h2{margin:0 0 16px}</style></head><body>
<div id="shopify-section-header" class="shopify-section"><header style="height:90px;background:#222;color:#fff;padding:30px;box-sizing:border-box;font:20px sans-serif">Shop test <a href="/" style="color:#fff">Home</a></header></div>
<main>
${section('hero', '<section><h1 id="hero-title" style="font:600 48px Georgia,serif">Doctor Formulated Supplement for Women</h1><p>Daily essentials for every stage.</p><a href="/collections/all" style="display:inline-block;padding:12px 24px;background:#111;color:#fff">Shop now</a></section>', 'padding:80px 40px;background:#f6efe6;min-height:420px;box-sizing:border-box')}
${section('promo', '<section id="promo-section"><h2 id="promo-text">Free shipping over $50</h2><p>On every order, every day.</p></section>', 'padding:40px;background:#e8f0ff;min-height:240px;box-sizing:border-box')}
${section('testimonials', '<section><h2>Loved by 10,000 women</h2><p>Five stars from real customers.</p></section>', 'padding:40px;background:#fff;min-height:300px;box-sizing:border-box')}
${section('featured-collection', '<section><h2>Best sellers</h2><p>Multivitamin, Omega, Iron.</p></section>', 'padding:40px;background:#fafafa;min-height:520px;box-sizing:border-box')}
</main>
<div id="shopify-section-footer" class="shopify-section"><footer style="padding:40px;background:#333;color:#fff;min-height:220px;box-sizing:border-box">Footer links</footer></div>
</body></html>`;

/** A report the fake script sends beside its page views, after them, with this body. */
const extraReport = (detail: string) => `
  setTimeout(function () {
    fetch('${REPORT}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ Detail: ${detail} }) }).catch(function () {});
  }, 300);`;

/**
 * More reports beside the marked page views, with no preview field. tracking: a consent report and a tracking event,
 * as Gruns' script sent on 9 Dec 2026 (these never carry the field). unmarkedView: one more page view, unmarked.
 */
const EXTRA = {
  tracking: extraReport("{ eventType: 'consent' }") + extraReport("{ eventType: 'custom_event', type: 'track', name: 'scrollDepth' }"),
  unmarkedView: extraReport("{ eventType: 'page_view' }"),
};

/** A page that reports a visit three ways, with this preview mark, for the guard's own case. */
const marksPage = (preview: string) => `<!doctype html><html><body><p>Shop</p><script>${reports(`{ eventType: 'page_view', preview: '${preview}' }`)}</script></body></html>`;

const TEXT_TEST = (over: Partial<Exp> = {}): Exp => ({
  id: 'exp-promo',
  versions: [
    { id: 'exp-promo-a', name: 'Control' },
    { id: 'exp-promo-b', name: 'Free returns', edit: { selector: '#promo-text', find: 'Free shipping over $50', replace: 'Free returns, always' } },
  ],
  dealt: { ordinary: 0 },
  ...over,
});

// ---- The local proxy: the fake store, the fake script, and nothing else ----

type Asked = { method: string; url: string; mobile: boolean; page: boolean };
const asked: Asked[] = [];
const left: string[] = [];
let site = { html: STORE, script: toolScript([TEXT_TEST()]) };

async function proxy(): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    let u: URL;
    try {
      u = new URL(req.url ?? '');
    } catch {
      left.push(`${req.method} ${req.url}`);
      res.writeHead(400).end();
      return;
    }
    asked.push({ method: req.method ?? '', url: u.href, mobile: /Mobile/.test(String(req.headers['user-agent'] ?? '')), page: /text\/html/.test(String(req.headers.accept ?? '')) });
    // A store that moved: every page of its old address opens on the new one.
    if (u.hostname === 'old.test') {
      res.writeHead(301, { location: `${ORIGIN}${u.pathname}${u.search}` }).end();
      return;
    }
    if (u.hostname === 'shop.test') {
      res.writeHead(u.pathname === '/favicon.ico' ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }).end(u.pathname === '/favicon.ico' ? '' : site.html);
      return;
    }
    if (u.href === TOOL) {
      res.writeHead(200, { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' }).end(site.script);
      return;
    }
    left.push(`${req.method} ${u.href}`);
    res.writeHead(403).end();
  });
  server.on('connect', (req, socket) => {
    socket.on('error', () => {});
    left.push(`CONNECT ${req.url}`);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  server.on('clientError', (_e, socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return server;
}

// ---- One capture ----

const polite = new Politeness({ ownSites: ['shop.test', 'old.test'] });
/** A pinned page the crawler asked for: one that names a version. A page the store's script opens afterwards does not (the tool takes igTg out first). */
const pinned = (a: Asked) => a.page && a.url.includes('igTg=');

async function capture(browser: Browser, name: string, opts: { url?: string; html?: string; exps: Exp[]; variant?: Parameters<typeof toolScript>[1]; pin: string[]; run?: PinRun; both?: boolean; bar?: string[]; blur?: boolean; pages?: AbExperiment[]; host?: string }) {
  site = { html: opts.html ?? STORE, script: toolScript(opts.exps, opts.variant) };
  const out = path.join(DIR, name.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 60));
  const run = opts.run ?? new PinRun(8);
  const capture: CaptureOptions = { ...DEFAULT_CAPTURE, out, only: opts.both ? null : 'desktop', quality: 80, host: opts.host ?? 'shop.test', lane: 'other', abVersions: true, abPin: true, abPinBar: opts.bar, blurPeople: opts.blur ?? true };
  const from = asked.length;
  const r: PageResult = await capturePage(browser, opts.url ?? `${ORIGIN}/`, capture, polite, { run, tests: opts.pin, pages: opts.pages });
  const dir = path.join(out, opts.host ?? 'shop.test', r.slug);
  const manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => 'null')) as Manifest | null;
  const mine = asked.slice(from);
  return { r, run, dir, manifest, versions: manifest?.abVersions ?? [], navigations: mine.filter(pinned), asked: mine, said: r.lines.filter((l) => /A\/B/.test(l)).map((l) => l.trim()).join(' | ') };
}

/** A reviewer's photo that is easy to tell blurred: a fine black and white checkerboard, all sharp edges. */
const CHECKER = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><defs><pattern id="c" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="10" height="10"/><rect x="10" y="10" width="10" height="10"/></pattern></defs><rect width="160" height="160" fill="#fff"/><rect width="160" height="160" fill="url(#c)"/></svg>')}`;

/** How red a picture is: the promotion is pale blue (green 240); under the red widget its green would be near 0. */
const green = async (file: string) => (await sharp(file).stats()).channels[1].mean;

async function main(): Promise<void> {
  await rm(DIR, { recursive: true, force: true });
  const server = await proxy();
  const port = (server.address() as AddressInfo).port;
  const browser = await chromium.launch({
    proxy: { server: `http://127.0.0.1:${port}` },
    // No host can be looked up: a request that slipped past the proxy would fail here, never reach anyone.
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  try {
    {
      const name = 'a text test: both versions pictured on the block it changes, the widget hidden';
      const c = await capture(browser, name, { exps: [TEXT_TEST()], pin: ['exp-promo'] });
      const promo = c.manifest?.blocks.find((b) => b.viewport === 'desktop' && /Free shipping over \$50/.test(b.text ?? ''));
      const [a, b] = c.versions;
      const sameAsCapture = a?.file && promo?.file ? (await readFile(path.join(c.dir, a.file))).equals(await readFile(path.join(c.dir, promo.file))) : false;
      const g = b?.file ? await green(path.join(c.dir, b.file)) : 0;
      const ok = c.versions.length === 2 && !!promo
        && c.versions.every((v) => v.ref === promo.ref && v.viewport === 'desktop' && v.experimentId === 'exp-promo' && v.file && /^versions\/d-\d{2}-[0-9a-f]{8}-[12]\.jpg$/.test(v.file) && !v.error)
        && a.variationId === 'exp-promo-a' && a.captured && sameAsCapture
        && b.variationId === 'exp-promo-b' && !b.captured && b.text.includes('Free returns, always') && g > 150
        && c.navigations.length === 2 && c.r.pinnedVisits === 2;
      note(name, ok, `${c.versions.map((v) => `${v.file} "${v.text.slice(0, 30)}"${v.captured ? ' (captured)' : ''}`).join(' | ')} · copy of the capture's picture: ${sameAsCapture} · green ${Math.round(g)} · ${c.navigations.length} pinned visit(s) · ${c.said}`);
    }
    {
      // Tests that cannot show (src/ab-targets.ts): the store changed its page after the test was made, so the edit's
      // part of the page is not on it. No pinned visit; the result says the part was missing.
      const name = 'a test whose edit aims at a part not on the page: no pinned visit, said to be broken';
      const old = TEXT_TEST({ versions: [TEXT_TEST().versions[0], { ...TEXT_TEST().versions[1], edit: { selector: '#promo-text-2025', find: 'Free shipping over $50', replace: 'Free returns, always' } }] });
      const c = await capture(browser, name, { exps: [old], pin: ['exp-promo'] });
      const t = c.r.abTargets?.['exp-promo'];
      const ok = c.versions.length === 0 && c.navigations.length === 0 && !c.r.pinnedVisits && t?.gone === true && c.said.includes(TARGET_GONE);
      note(name, ok, `target ${JSON.stringify(t)} · ${c.navigations.length} pinned visit(s) · ${c.said}`);
    }
    {
      // The capture is dealt a version like any shopper: dealt the new one, the old text is gone from the page, and the
      // new text there says the edit works.
      const name = 'dealt the version that changed the text: the part is found, both versions pictured';
      const c = await capture(browser, name, { exps: [TEXT_TEST({ dealt: { ordinary: 1 } })], pin: ['exp-promo'] });
      const t = c.r.abTargets?.['exp-promo'];
      const ok = t?.gone === false && c.versions.length === 2 && c.navigations.length === 2;
      note(name, ok, `target ${JSON.stringify(t)} · ${c.versions.length} version(s) · ${c.navigations.length} pinned visit(s) · ${c.said}`);
    }
    {
      // The guard's own reading, without a capture: what each stopped report said.
      const read = async (preview: string) => {
        site = { html: marksPage(preview), script: '' };
        const context = await browser.newContext();
        const guard = await blockTestReports(context);
        const p = await context.newPage();
        await p.goto(`${ORIGIN}/marks`, { waitUntil: 'load' });
        await p.waitForTimeout(1200);
        await context.close();
        return guard;
      };
      const yes = await read('true');
      const no = await read('false');
      note(
        'the preview mark is read from each report stopped: fetch, a fetch kept alive, a beacon',
        yes.blocked === 3 && yes.marks.length === 3 && yes.marks.every(Boolean) && no.marks.length === 3 && no.marks.every((m) => !m)
          // And what each one was, for the log: never its body.
          && yes.reports.length === 3 && yes.reports.every((r) => r.mark === 'preview' && r.where === 'api.intelligems.io/v3/track' && r.method === 'POST' && r.events.join() === 'page_view' && r.bytes > 0)
          && no.reports.every((r) => r.mark === 'not-preview'),
        `preview "true": ${yes.marks.join(', ')} (${yes.blocked} stopped) · preview "false": ${no.marks.join(', ')} (${no.blocked} stopped) · read as ${yes.reports.map((r) => `${r.mark}/${r.how}/${r.events.join('+')}`).join(', ')}`,
      );
    }
    {
      const name = 'a script that ignores ig-preview: no picture, and pinning stops for the run';
      const run = new PinRun(8);
      const c = await capture(browser, name, { exps: [TEXT_TEST()], variant: { ignorePreview: true }, pin: ['exp-promo'], run });
      // The same run, another page, with a script that would have worked: never visited pinned.
      const next = await capture(browser, `${name} (next page)`, { url: `${ORIGIN}/pages/second`, exps: [TEXT_TEST()], pin: ['exp-promo'], run });
      note(
        name,
        c.versions.length === 0 && !!run.stopped && /not marked as a preview/.test(run.stopped) && c.navigations.length === 1 && next.navigations.length === 0 && next.versions.length === 0 && /pinning stopped for this run/.test(next.said),
        `stopped: ${run.stopped} · ${c.navigations.length} pinned visit(s), then ${next.navigations.length} on the next page · ${next.said}`,
      );
    }
    {
      const name = 'a script with no word of either parameter: no pinned visit at all';
      const c = await capture(browser, name, { exps: [TEXT_TEST()], variant: { noStrings: true }, pin: ['exp-promo'] });
      note(name, c.navigations.length === 0 && c.versions.length === 0 && /script changed/.test(c.said), `${c.navigations.length} pinned visit(s) · ${c.said}`);
    }
    {
      const name = 'a version that sends the browser to another page: no picture';
      const away: Exp = {
        id: 'exp-away',
        versions: [{ id: 'exp-away-a', name: 'Control' }, { id: 'exp-away-b', name: 'Elsewhere', js: "if (location.pathname === '/') addEventListener('load', function () { setTimeout(function () { location.replace('/pages/elsewhere' + location.search); }, 50); });" }],
        dealt: { ordinary: 0 },
      };
      const c = await capture(browser, name, { exps: [away], pin: ['exp-away'] });
      note(name, c.versions.length === 0 && c.navigations.length === 2 && /another page/.test(c.said), `${c.versions.length} picture(s) · ${c.navigations.length} pinned visit(s) · ${c.said}`);
    }
    {
      const name = "another live test, dealt again on each visit: only the pinned test's block is pictured";
      const hero: Exp = {
        id: 'exp-hero',
        versions: [{ id: 'exp-hero-a', name: 'Supplement' }, { id: 'exp-hero-b', name: 'Multivitamin', js: "document.getElementById('hero-title').textContent = 'Doctor Formulated Multivitamin for Women';" }],
        dealt: { ordinary: 0 },
      };
      const other = TEXT_TEST({ id: 'exp-other', versions: TEXT_TEST().versions.map((v) => ({ ...v, id: v.id.replace('promo', 'other') })), dealt: { ordinary: 0, preview: 'opposite' } });
      const c = await capture(browser, name, { exps: [hero, other], pin: ['exp-hero'] });
      const heroBlock = c.manifest?.blocks.find((b) => b.viewport === 'desktop' && /Doctor Formulated/.test(b.text ?? ''));
      note(
        name,
        c.versions.length === 2 && !!heroBlock && c.versions.every((v) => v.experimentId === 'exp-hero' && v.ref === heroBlock.ref && v.file) && c.versions[0].captured && c.versions[1].text.includes('Multivitamin'),
        `${c.versions.map((v) => `${v.ref} ${v.variationId}${v.captured ? ' (captured)' : ''}`).join(', ') || 'nothing'} · the hero is ${heroBlock?.ref} · ${c.said}`,
      );
    }
    {
      const name = 'a test for phones: no visit at the desktop width, both versions on the phone';
      const c = await capture(browser, name, { exps: [TEXT_TEST({ devices: ['mobile'] })], pin: ['exp-promo'], both: true });
      const desktop = c.navigations.filter((a) => !a.mobile).length;
      const phone = c.navigations.filter((a) => a.mobile).length;
      note(name, desktop === 0 && phone === 2 && c.versions.length === 2 && c.versions.every((v) => v.viewport === 'mobile' && v.file), `pinned visits: desktop ${desktop}, phone ${phone} · ${c.versions.map((v) => v.file).join(', ')} · ${c.said}`);
    }
    {
      // A preview bar by a name we do not know (9 Dec 2026): flagged, with the bar first among what may be it, and no
      // picture; given its name with --preview-bar, it is hidden and both versions are pictured.
      const name = 'a preview bar by a name we do not know: flagged with the bar listed, no picture; named, it is hidden';
      const strip = { widgetId: 'shop-preview-strip' };
      const unknown = await capture(browser, `${name} (unnamed)`, { exps: [TEXT_TEST()], variant: strip, pin: ['exp-promo'] });
      const flag = unknown.run.bar;
      const lines = flag ? previewBarFlagLines(flag) : [];
      const named = await capture(browser, `${name} (named)`, { exps: [TEXT_TEST()], variant: strip, pin: ['exp-promo'], bar: ['#shop-preview-strip'] });
      const b = named.versions.find((v) => v.variationId === 'exp-promo-b');
      const g = b?.file ? await green(path.join(named.dir, b.file)) : 0;
      const ok = unknown.versions.length === 0 && unknown.navigations.length === 1
        && /^preview bar not removed/.test(unknown.run.stopped ?? '') && flag?.candidates[0]?.selector === '#shop-preview-strip'
        && lines[0]?.startsWith('::warning title=Preview bar not removed::') && lines.some((l) => l.includes('--preview-bar "<selector>"'))
        && named.versions.length === 2 && g > 150 && !named.run.bar && !named.run.stopped;
      note(name, ok, `flag: ${flag ? `${flag.reason}; listed first ${flag.candidates[0]?.selector ?? 'nothing'} of ${flag.candidates.length}` : 'none'} · ${unknown.navigations.length} pinned visit(s), then stopped · named: ${named.versions.length} picture(s), green ${Math.round(g)}`);
    }
    {
      // Gruns (9 Dec 2026): the page views marked as a preview, consent and tracking reports with no preview field.
      // Those never carry it: both versions pictured, nothing flagged.
      const name = 'consent and tracking reports with no preview field beside marked page views: both versions pictured';
      const c = await capture(browser, name, { exps: [TEXT_TEST()], variant: { extra: 'tracking' }, pin: ['exp-promo'] });
      const ok = c.versions.length === 2 && c.versions.every((v) => v.file && !v.error) && !c.run.stopped && !c.run.reports && c.navigations.length === 2;
      note(name, ok, `${c.versions.map((v) => v.file ?? v.error).join(', ')} · stopped: ${c.run.stopped ?? 'no'} · ${c.navigations.length} pinned visit(s)`);
    }
    {
      // A page view with no preview mark beside marked ones: pinning stops, and every report of the visit is listed at
      // the end of the run with what it says about preview and whether it stopped the visit.
      const name = 'a page view with no preview mark beside marked ones: pinning stops, every report listed with why';
      const c = await capture(browser, name, { exps: [TEXT_TEST()], variant: { extra: 'unmarkedView' }, pin: ['exp-promo'] });
      const flag = c.run.reports;
      const lines = flag ? previewReportLines(flag) : [];
      const off = flag?.reports.filter((r) => r.mark !== 'preview') ?? [];
      const ok = c.versions.length === 0 && c.navigations.length === 1 && /^1 of 4 report\(s\) of the visit not marked as a preview \(1 a page view with no preview mark\)$/.test(c.run.stopped ?? '')
        && off.length === 1 && off[0].events.join() === 'page_view' && off[0].type === 'application/json'
        && lines[0]?.startsWith('::warning title=Reports not marked as a preview::shop.test (desktop)')
        && lines.some((l) => /STOPS: a page view with no preview mark · POST api\.intelligems\.io\/v3\/track .* events: page_view$/.test(l));
      note(name, ok, `stopped: ${c.run.stopped ?? 'no'} · ${c.navigations.length} pinned visit(s) · ${lines.filter((l) => /^\s+\d+\./.test(l)).map((l) => l.trim().split(' · ')[0]).join(' | ')}`);
    }
    {
      // Gruns (9 Dec 2026): something named like the tool that only the preview shows, a section in the page's flow
      // (the buy box the test changes). Not a bar: both versions pictured, nothing flagged.
      const name = "a section named like the tool in the page's flow, only in the preview: both versions pictured";
      const c = await capture(browser, name, { exps: [TEXT_TEST()], variant: { widget: 'none', namedSection: true }, pin: ['exp-promo'] });
      const ok = c.versions.length === 2 && c.versions.every((v) => v.file && !v.error) && !c.run.stopped && !c.run.bar && c.navigations.length === 2;
      note(name, ok, `${c.versions.map((v) => v.file ?? v.error).join(', ')} · stopped: ${c.run.stopped ?? 'no'} · ${c.navigations.length} pinned visit(s)`);
    }
    {
      // A survey (ab-capture --survey): a failed check stops nothing. The first page's script ignores ig-preview, so
      // both its versions fail the reports check, and both are visited all the same; the next page is visited too.
      // Every check is written down, and nothing is kept: no version, no picture.
      const name = 'a survey: every check written down, a failed one stops nothing, nothing kept';
      const run = new PinRun(8, new Map(), true);
      const bad = await capture(browser, name, { exps: [TEXT_TEST()], variant: { ignorePreview: true }, pin: ['exp-promo'], run });
      const good = await capture(browser, `${name} (next page)`, { url: `${ORIGIN}/pages/second`, exps: [TEXT_TEST()], pin: ['exp-promo'], run });
      const rows = run.surveyed.map((r) => `${new URL(r.url).pathname} ${r.what}: ${r.problems.length ? r.problems.map((p) => p.split(':')[0]).join('+') : r.pixels ?? 'PASS'}`).join(' | ');
      const pictures = async (dir: string) => (await readdir(path.join(dir, 'versions')).catch((): string[] => [])).length;
      const lines = surveyLines(run.surveyed);
      const ok = !run.stopped && bad.navigations.length === 2 && good.navigations.length === 2 && bad.versions.length === 0 && good.versions.length === 0
        && (await pictures(bad.dir)) === 0 && (await pictures(good.dir)) === 0
        && rows === '/ version 1 of 2: reports | / version 2 of 2: reports | / which blocks: PASS | / pictures: seen | /pages/second version 1 of 2: PASS | /pages/second version 2 of 2: PASS | /pages/second which blocks: PASS | /pages/second pictures: seen'
        && lines[0].startsWith('::notice title=Pinning survey::4 pinned visit(s) on 1 store(s): 2 passed every check, 2 failed one or more.')
        && lines.some((l) => /^ {6}reports: 3, 0 marked as a preview, 0 of another kind with no preview field, 3 stopping \(page_view\)$/.test(l));
      note(name, ok, `${rows} · stopped: ${run.stopped ?? 'no'} · ${bad.navigations.length}+${good.navigations.length} pinned visit(s)`);
    }
    {
      // The survey of 9 Dec 2026: nine stores' tests changed no block by the reading (text, picture addresses, colours
      // and fonts of headings, buttons and links). A test that only adds a border to a block, which the reading
      // misses: comparing the pictures finds it, and says the reading saw no change. Nothing kept.
      const name = 'a survey: a change the reading misses is found by comparing the pictures';
      const run = new PinRun(8, new Map(), true);
      const border: Exp = {
        id: 'exp-border',
        versions: [
          { id: 'exp-border-a', name: 'Control' },
          { id: 'exp-border-b', name: 'Border', js: "document.querySelector('.section-testimonials section').style.borderTop = '16px solid #c00000';" },
        ],
        dealt: { ordinary: 0 },
      };
      const c = await capture(browser, name, { url: `${ORIGIN}/pages/third`, exps: [border], variant: { widget: 'none' }, pin: ['exp-border'], run });
      const row = run.surveyed.find((r) => r.what === 'pictures');
      const lines = surveyLines(run.surveyed);
      const left = (await readdir(path.join(c.dir, 'versions')).catch((): string[] => [])).length;
      const ok = row?.pixels === 'unseen' && row.details.some((d) => /^block \d+ \(.*"Loved by 10,000 women.*\): version 2 differs in .*, the reading saw no change$/.test(d))
        && run.surveyed.some((r) => r.what === 'which blocks' && !r.problems.length && r.details.some((d) => /chosen by their pictures, the capture shows version 1$/.test(d)))
        && c.versions.length === 0 && left === 0 && c.navigations.length === 2
        && lines.includes('    a block looks different on screen and the reading saw no change: 1 (shop.test desktop)');
      note(name, ok, `${row?.verdict ?? 'no pictures row'} · ${row?.details.join(' | ') ?? ''} · ${left} picture(s) left`);
    }
    {
      // Alyahealth, 21 Dec 2026: a badge another company serves in a frame, which one version hides with a style of
      // its own. No text, picture or colour of the page differs. The reading sees the frame shown in one version and
      // not the other, and the test's own style says which block: chosen by the reading, not by the pictures.
      const name = 'a frame one version hides is read as a change, in the block the test\'s own style names';
      const badge = "var s = document.querySelector('.section-testimonials section'); var f = document.createElement('iframe'); f.id = 'endorsed-badge'; f.setAttribute('srcdoc', '<p>Clinicians choice</p>'); f.style.cssText = 'display:block;width:240px;height:60px;border:0'; s.insertBefore(f, s.firstChild);";
      const frame: Exp = {
        id: 'exp-frame',
        versions: [
          { id: 'exp-frame-a', name: 'With the badge', js: badge },
          { id: 'exp-frame-b', name: 'Without', js: badge, css: '/* holdout */ #endorsed-badge, #not-on-this-page { display: none !important; }' },
        ],
        dealt: { ordinary: 0 },
      };
      const c = await capture(browser, name, { url: `${ORIGIN}/pages/third`, exps: [frame], variant: { widget: 'none' }, pin: ['exp-frame'] });
      const [a, b] = c.versions;
      const ok = c.versions.length === 2 && c.versions.every((v) => v.file && !v.error && v.ref === a.ref) && a.captured && !b.captured
        && !/chosen by their pictures/.test(c.said) && c.navigations.length === 2 && !c.run.stopped;
      note(name, ok, `${c.versions.map((v) => `${v.variationId} ${v.file ?? v.error}`).join(', ')} · ${c.said}`);
    }
    {
      // The same border in a pinned run: chosen by the pictures, each version's picture its own visit's, the border
      // only in version 2's (Alya's badge and Aurabora's banner, 9 Dec 2026).
      const name = 'a change the reading misses is pictured, chosen by the pictures';
      const border: Exp = {
        id: 'exp-border',
        versions: [
          { id: 'exp-border-a', name: 'Control' },
          { id: 'exp-border-b', name: 'Border', js: "document.querySelector('.section-testimonials section').style.borderTop = '16px solid #c00000';" },
        ],
        dealt: { ordinary: 0 },
      };
      const c = await capture(browser, name, { url: `${ORIGIN}/pages/third`, exps: [border], variant: { widget: 'none' }, pin: ['exp-border'] });
      const [a, b] = c.versions;
      const red = async (file: string) => {
        const { data, info } = await sharp(path.join(c.dir, file)).extract({ left: 0, top: 0, width: 40, height: 10 }).raw().toBuffer({ resolveWithObject: true });
        let n = 0;
        for (let i = 0; i < data.length; i += info.channels) if (data[i] > 150 && data[i + 1] < 80) n++;
        return n / (data.length / info.channels);
      };
      const ra = a?.file ? await red(a.file) : 1;
      const rb = b?.file ? await red(b.file) : 0;
      const ok = c.versions.length === 2 && c.versions.every((v) => v.file && !v.error && v.ref === a.ref) && a.captured && !b.captured
        && ra < 0.1 && rb > 0.5 && /chosen by their pictures/.test(c.said) && c.navigations.length === 2 && !c.run.stopped;
      note(name, ok, `${c.versions.map((v) => `${v.variationId} ${v.file ?? v.error}`).join(', ')} · red ${ra.toFixed(2)} / ${rb.toFixed(2)} · ${c.said}`);
    }
    {
      // Magic Mind, 9 Dec 2026: a chat button named like a preview, small and fixed, that only the pinned visits had.
      const name = "a store's small chat button named like a preview is not the bar: both versions pictured";
      const c = await capture(browser, name, { exps: [TEXT_TEST()], variant: { widget: 'none', bubble: true }, pin: ['exp-promo'] });
      const ok = c.versions.length === 2 && c.versions.every((v) => v.file && !v.error) && !c.run.stopped && !c.run.bar && c.navigations.length === 2;
      note(name, ok, `${c.versions.map((v) => v.file).join(', ')} · stopped: ${c.run.stopped ?? 'no'}`);
    }
    {
      // Act + Acre, 10 Dec 2026: a YouTube video named like a preview, far down the page, named afresh on each load.
      const name = 'a video named like a preview, far down the page, new on each load: both versions pictured';
      const every = await capture(browser, name, { exps: [TEXT_TEST()], variant: { widget: 'none', video: 'every' }, pin: ['exp-promo'] });
      const only = await capture(browser, `${name} (only in the preview)`, { exps: [TEXT_TEST()], variant: { widget: 'none', video: 'preview' }, pin: ['exp-promo'] });
      const ok = [every, only].every((c) => c.versions.length === 2 && c.versions.every((v) => v.file && !v.error) && !c.run.stopped && !c.run.bar);
      note(name, ok, `every load: ${every.versions.map((v) => v.file).join(', ')} · stopped: ${every.run.stopped ?? 'no'} · only in the preview: ${only.versions.map((v) => v.file).join(', ')} · stopped: ${only.run.stopped ?? 'no'}`);
    }
    {
      // Aurabora, 9 Dec 2026: the script leaves igTg in the address, and marks its reports as a preview, so it read the
      // version from the address all the same. Pictured, and the note says so. One that marks nothing still stops.
      const name = 'a script that leaves igTg in the address but marks its reports as a preview: pictured, written down';
      const c = await capture(browser, name, { exps: [TEXT_TEST()], variant: { widget: 'none', keepParam: true }, pin: ['exp-promo'] });
      const bad = await capture(browser, `${name} (no preview)`, { exps: [TEXT_TEST()], variant: { widget: 'none', keepParam: true, ignorePreview: true }, pin: ['exp-promo'] });
      const ok = c.versions.length === 2 && c.versions.every((v) => v.file && !v.error) && !c.run.stopped && /left igTg in the address \(its reports marked as a preview\)/.test(c.said)
        && bad.versions.length === 0 && !!bad.run.stopped;
      note(name, ok, `${c.said} · without a preview: stopped: ${bad.run.stopped ?? 'no'}`);
    }
    {
      // A test whose versions are other pages (src/ab-page-versions.ts; Craft Mix's redirect, Once Upon a Farm's home
      // page template, 9 Dec 2026): each version's page opened by its own address, the tool's script never loaded in
      // those visits, and the first screen pictured. Nothing reported (the last check).
      const name = 'a redirect and a home page template: each version page pictured, the tool kept off';
      const base = { name: 'Test', toolType: 'redirect', preview: false, pages: [], audience: { countries: [], excludedCountries: [], devices: [], rules: [] } };
      const moves: AbExperiment = {
        ...base, id: 'exp-move', type: 'redirect',
        variations: [
          { id: 'exp-move-a', name: 'Control', control: true, share: 50, changes: [] },
          { id: 'exp-move-b', name: 'Elsewhere', control: false, share: 50, changes: [{ kind: 'redirect', from: `${ORIGIN}/pages/second`, to: `${ORIGIN}/pages/third` }] },
        ],
      };
      const c = await capture(browser, name, { url: `${ORIGIN}/pages/second`, exps: [TEXT_TEST()], variant: { widget: 'none' }, pin: [], pages: [moves] });
      const tool = c.asked.filter((a) => a.url === TOOL).length;
      const [a, b] = c.manifest?.abPages ?? [];
      const files = await Promise.all((c.manifest?.abPages ?? []).map((p) => (p.file ? readFile(path.join(c.dir, p.file)).then((x) => x.length, () => 0) : Promise.resolve(0))));
      const farm: AbExperiment = {
        ...base, id: 'exp-view', type: 'theme',
        variations: [
          { id: 'exp-view-a', name: 'Control', control: true, share: 50, changes: [{ kind: 'template', template: 'index', view: null }] },
          { id: 'exp-view-b', name: 'Video', control: false, share: 50, changes: [{ kind: 'template', template: 'index', view: 'video' }] },
        ],
      };
      const t = await capture(browser, `${name} (template)`, { exps: [TEXT_TEST()], variant: { widget: 'none' }, pin: [], pages: [farm] });
      const views = t.asked.filter((x) => x.page && /\?view=video$/.test(x.url)).length;
      const ok = c.manifest?.abPages?.length === 2 && a.original && a.url === `${ORIGIN}/pages/second` && !b.original && b.url === `${ORIGIN}/pages/third`
        && files.every((n) => n > 1000) && a.width === 1440 && a.kind === 'redirect' && tool === 1 && c.r.pinnedVisits === 2 && /2 page\(s\) of 2 versions \(redirect\)/.test(c.said)
        && t.manifest?.abPages?.filter((p) => p.file).length === 2 && views === 1 && !c.run.stopped;
      note(name, ok, `${(c.manifest?.abPages ?? []).map((p) => `${p.url} ${p.file ?? p.error}`).join(', ')} · the tool's script asked for ${tool} time(s) · ${c.said} · template: ${t.said}`);
    }
    {
      // Cocofloss, 16 Dec 2026: the store moved, and every page of the address Blimp knows opens on the new one.
      const name = 'a store that moved to another address: each version page pictured there';
      const base = { name: 'Test', toolType: 'theme', preview: false, audience: { countries: [], excludedCountries: [], devices: [], rules: [] } };
      const floss: AbExperiment = {
        ...base, id: 'exp-floss', type: 'theme', pages: [{ on: 'path', match: 'equals', value: '/products/floss' }],
        variations: [
          { id: 'exp-floss-a', name: 'Control', control: true, share: 50, changes: [{ kind: 'template', template: 'product', view: null }] },
          { id: 'exp-floss-b', name: 'Refresh', control: false, share: 50, changes: [{ kind: 'template', template: 'product', view: 'refresh' }] },
        ],
      };
      const c = await capture(browser, name, { url: 'http://old.test/products/floss', host: 'old.test', exps: [TEXT_TEST()], variant: { widget: 'none' }, pin: [], pages: [floss] });
      const shown = (c.manifest?.abPages ?? []).map((p) => `${p.url} ${p.file ?? p.error}`);
      const ok = c.manifest?.abPages?.length === 2 && c.manifest.abPages.every((p) => p.file && !p.error)
        && c.manifest.abPages[0].url === `${ORIGIN}/products/floss` && c.manifest.abPages[1].url === `${ORIGIN}/products/floss?view=refresh`
        && c.asked.filter((x) => x.page && x.url.startsWith('http://old.test/')).length === 1 && !c.run.stopped;
      note(name, ok, `${shown.join(', ')} · ${c.said}`);
    }
    {
      // The first real run (9 Dec 2026): no preview bar on the page at all, only the store's own things, one of them
      // named like the bar (an Instagram feed, "ig-feed"). Clean: both versions pictured, nothing flagged.
      const name = "no preview bar at all, the store's own ig-feed beside it: both versions pictured, nothing flagged";
      const html = STORE.replace('<p>Multivitamin, Omega, Iron.</p>', '<p>Multivitamin, Omega, Iron.</p><div class="ig-feed" style="padding:20px;background:#eee">Follow us</div>');
      const c = await capture(browser, name, { html, exps: [TEXT_TEST()], variant: { widget: 'none' }, pin: ['exp-promo'] });
      const b = c.versions.find((v) => v.variationId === 'exp-promo-b');
      const g = b?.file ? await green(path.join(c.dir, b.file)) : 0;
      const ok = c.versions.length === 2 && c.versions.every((v) => v.file && !v.error) && g > 150 && !c.run.stopped && !c.run.bar && c.navigations.length === 2;
      note(name, ok, `${c.versions.map((v) => v.file).join(', ')} · green ${Math.round(g)} · stopped: ${c.run.stopped ?? 'no'} · ${c.navigations.length} pinned visit(s)`);
    }
    {
      const name = 'a preview bar by a name we know that will not hide: flagged, no picture';
      const c = await capture(browser, name, { exps: [TEXT_TEST()], variant: { widget: 'stubborn' }, pin: ['exp-promo'] });
      const flag = c.run.bar;
      const ok = c.versions.length === 0 && c.navigations.length === 1 && /would not hide$/.test(c.run.stopped ?? '') && flag?.candidates[0]?.selector === '#ig-preview-widget';
      note(name, ok, `stopped: ${c.run.stopped ?? 'no'} · listed first ${flag?.candidates[0]?.selector ?? 'nothing'} · ${c.navigations.length} pinned visit(s)`);
    }
    {
      const name = 'a preview bar that arrives late, under a name we do not know: caught just before the pictures';
      const c = await capture(browser, name, { exps: [TEXT_TEST()], variant: { widget: 'late', widgetId: 'shop-preview-late' }, pin: ['exp-promo'] });
      const flag = c.run.bar;
      const left = (await readdir(path.join(c.dir, 'versions')).catch(() => [] as string[])).length;
      // Every visit pictures every block, so the first visit already looks again just before its pictures.
      const ok = c.versions.length === 0 && left === 0 && c.navigations.length === 1 && /just before the pictures$/.test(c.run.stopped ?? '') && flag?.candidates[0]?.selector === '#shop-preview-late';
      note(name, ok, `stopped: ${c.run.stopped ?? 'no'} · listed first ${flag?.candidates[0]?.selector ?? 'nothing'} · files left ${left} · ${c.navigations.length} pinned visit(s)`);
    }
    {
      // Shoppers' personal data (docs/SHOPPER-DATA.md, merged 9 Dec 2026): a pinned picture blurs the reviewer's name
      // and photo as the capture's own pictures do. Measured against the same page with the blur off: the photo's
      // sharp edges make the picture far less sharp once blurred.
      const name = "a pinned picture blurs the people in it, as the capture's own pictures do";
      const html = STORE.replace('<p>Five stars from real customers.</p>', `<p id="quote">Five stars from real customers.</p><img src="${CHECKER}" width="160" height="160" alt=""><p class="review-author">Jane Doe</p>`);
      const quote: Exp = {
        id: 'exp-quote',
        versions: [{ id: 'exp-quote-a', name: 'Control' }, { id: 'exp-quote-b', name: 'Short quote', edit: { selector: '#quote', find: 'Five stars from real customers.', replace: 'Five stars, every time.' } }],
        dealt: { ordinary: 0 },
      };
      const on = await capture(browser, name, { html, exps: [quote], pin: ['exp-quote'] });
      const off = await capture(browser, `blur off: ${name}`, { html, exps: [quote], pin: ['exp-quote'], blur: false });
      const sharpness = async (c: typeof on) => {
        const b = c.versions.find((v) => v.variationId === 'exp-quote-b');
        return b?.file && !b.captured ? (await sharp(path.join(c.dir, b.file)).stats()).sharpness : 0;
      };
      const [blurred, plain] = [await sharpness(on), await sharpness(off)];
      const ok = on.versions.length === 2 && off.versions.length === 2 && /people: 1 name\(s\), 1 photo\(s\)/.test(on.said) && !/people:/.test(off.said)
        && blurred > 0 && blurred < plain * 0.6;
      note(name, ok, `sharpness of the pinned picture: blurred ${blurred.toFixed(1)}, blur off ${plain.toFixed(1)} · ${on.said}`);
    }
  } finally {
    await browser.close();
    server.close();
  }
  {
    // Any request at all that names a version, a page or not, must say it is a preview too.
    const alone = asked.filter((a) => a.url.includes('igTg=') && !a.url.includes('ig-preview='));
    const pins = asked.filter(pinned);
    note('every pinned page asked for carries both parameters, never igTg alone', pins.length > 0 && alone.length === 0, `${pins.length} pinned page request(s) · igTg alone: ${alone.map((a) => a.url).join(', ') || 'none'}`);
    note("nothing left the browser: no report of a visit, no other host", left.length === 0, left.length ? `left: ${[...new Set(left)].join(', ')}` : 'nothing');
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `; failed: ${failed.map((f) => f.name).join('; ')}` : ''}. Captures in ${DIR}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
