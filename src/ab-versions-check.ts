// Checks the A/B versions step (src/ab-versions.ts) on local pages in Chromium, and that the testing tool's
// reports of our visit never leave the browser (src/ab-guard.ts). No network: every request is answered by
// Playwright, the testing tool's script included, and every request is kept, so a second visit or a second
// fetch of the tool's script during the step shows. The browser cannot look up any host either, so nothing
// would reach the network even if a request slipped past every route. For the reports, the browser's only way
// out is a local proxy that writes down every connection it is asked for and refuses it.
//   npm run ab-versions-check
import { chromium, type Browser, type Page } from 'playwright';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { renderVersions, watchTestScripts, type VersionsResult } from './ab-versions.js';
import { blockTestReports } from './ab-guard.js';
import { hidePinned, restorePinned } from './page-script.js';

const ORIGIN = 'https://shop.test';
const TOOL = 'https://cdn.intelligems.io/esm/0a1b2c3d4e5f/bundle.js';
const DIR = path.resolve('_tmp/ab-versions-check');
const results: { name: string; ok: boolean; said: string }[] = [];
const note = (name: string, ok: boolean, said: string) => {
  results.push({ name, ok, said });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} -> ${said}`);
};

/** Sisterly's real test, trimmed: the same ids, names, page rule and injection (fixtures/ab-tests/sisterlylab.com). */
const SISTERLY = { experience: 'bd7e5303-3ad4-4e41-9a9b-feccaecdb9c0', control: '797bc4d4-9bab-43af-a725-32dc086427d5', variation: 'a81f4391-d2da-43f7-b613-20a1e210da67' };

type Spec = { js?: string; css?: string; devices?: string[]; page?: string; preview?: boolean };
/** An Intelligems configuration with one content test: the control, and a variation whose injection is `js`. */
function config(spec: Spec) {
  const id = SISTERLY.experience;
  return {
    storeName: 'shop.myshopify.com', storefrontToken: 'fake0000', buildId: 1,
    experiences: [{ id, isPreview: spec.preview === true, type: 'content/onsiteEdits', category: 'experiment', testTypes: { hasTestPricing: false, hasTestCampaign: false } }],
    onsiteEdits: [],
    onsiteInjections: [{ id: 'i1', variationId: SISTERLY.variation, customJs: spec.js ?? "document.documentElement.classList.add('ig-h1-b');", ...(spec.css ? { customCss: spec.css } : {}) }],
    variations: [
      { id: SISTERLY.control, experienceId: id, name: 'Control: Supplement', percentage: 50, isControl: true },
      { id: SISTERLY.variation, experienceId: id, name: 'Multivitamin', percentage: 50, isControl: false },
    ],
    audiences: spec.devices
      ? [{ experienceId: id, enabled: true, elseAction: 'assignVariation', elseVariationId: SISTERLY.control, filters: spec.devices.map((d, i) => ({ id: `f${i}`, priority: i, action: 'randomVariation', expression: [{ query: { key: 'device', value: d, filter: 'equals', type: 'device' } }] })) }]
      : [],
    experiencePageTargeting: [{ id: 'p1', filterType: 'url', expression: [{ query: { key: '', value: spec.page ?? '/', filter: 'equals', type: 'urlPath' } }], experienceId: id }],
    experienceProductTargeting: [], redirects: [], offers: [], exclusionGroups: [],
  };
}
/** The tool's script as a page loads it: the configuration in a JSON.parse of a template literal, then the visitor's version applied. */
const bundle = (spec: Spec, assign: string | null) =>
  `var kv=JSON.parse(\`${JSON.stringify(config(spec)).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}\`);` +
  (assign ? `document.documentElement.classList.add(${JSON.stringify(assign)});` : '');

/** Sisterly's hero as its page holds it: both headlines, and the CSS that shows the second when html has ig-h1-b. */
const HERO = `<section data-secref="b1" style="padding:80px 40px;background:#f6efe6">
  <style>.hero-h1-test__b{display:none}html.ig-h1-b .hero-h1-test__a{display:none}html.ig-h1-b .hero-h1-test__b{display:inline}</style>
  <h1 class="hero-h1-test" style="font:600 48px Georgia,serif;margin:0 0 16px"><span class="hero-h1-test__a">Doctor Formulated Supplement for Women</span><span class="hero-h1-test__b">Doctor Formulated Multivitamin for Women</span></h1>
  <p style="font:18px sans-serif">Daily essentials for every stage.</p></section>`;
const page = (body: string) => `<!doctype html><html class="js"><head><meta name="viewport" content="width=device-width,initial-scale=1"><script type="module" src="${TOOL}"></script><style>body{margin:0}</style></head><body class="template-index">
  <header data-secref="b0" style="height:90px;background:#222;color:#fff;font:20px sans-serif;padding:30px">Sisterly-like</header>${body}
  <section data-secref="b2" style="height:500px;padding:40px;font:18px sans-serif">Best sellers</section></body></html>`;

/** Every request that reached the test server, in order, with the time it was asked. */
const asked: { url: string; at: number }[] = [];

async function open(browser: Browser, url: string, html: string, script: string | null, phone = false): Promise<{ page: Page; scripts: Awaited<ReturnType<ReturnType<typeof watchTestScripts>>> }> {
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: phone, hasTouch: phone });
  await context.addInitScript('globalThis.__name = globalThis.__name || ((f) => f);');
  await context.route('**/*', (route) => {
    const u = route.request().url();
    asked.push({ url: u, at: Date.now() });
    if (u === TOOL && script !== null) return route.fulfill({ status: 200, contentType: 'application/javascript', body: script });
    if (u.startsWith(ORIGIN)) return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    return route.fulfill({ status: 404, body: '' });
  });
  const p = await context.newPage();
  const take = watchTestScripts(p);
  await p.goto(url, { waitUntil: 'load' });
  await p.waitForLoadState('networkidle').catch(() => {});
  return { page: p, scripts: await take() };
}

const BLOCKS = [{ ref: 'b0', index: 0 }, { ref: 'b1', index: 1 }, { ref: 'b2', index: 2 }];
const classesOf = (p: Page) => p.evaluate(() => [document.documentElement.className, document.body.className]);

async function run(browser: Browser, name: string, opts: { url?: string; assign: string | null; spec?: Spec; phone?: boolean; script?: string | null; popup?: boolean }): Promise<{ r: VersionsResult; before: string[]; after: string[]; during: string[]; dir: string; popupAfter: string | null }> {
  const dir = path.join(DIR, name.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
  const { page: p, scripts } = await open(browser, opts.url ?? `${ORIGIN}/`, page(HERO), opts.script === undefined ? bundle(opts.spec ?? {}, opts.assign) : opts.script, opts.phone);
  if (opts.popup) {
    // As on sisterlylab.com: the block loop looks for pinned layers at its start, and the store's sign-up
    // popup (a layer over the whole screen, Klaviyo's z-index) opens on a timer after that.
    await p.evaluate(hidePinned, { ref: 'b1', rescan: true });
    await p.evaluate(restorePinned);
    await p.evaluate(() => {
      const d = document.createElement('div');
      d.id = 'late-popup';
      d.setAttribute('role', 'dialog');
      d.setAttribute('aria-modal', 'true');
      d.setAttribute('style', 'position:fixed;inset:0;z-index:90000;background:#ff0000;color:#fff;font:40px sans-serif;padding:40px');
      d.textContent = 'Join the circle: 10% off your first order';
      document.body.append(d);
    });
  }
  const before = await classesOf(p);
  const start = Date.now();
  const r = await renderVersions(p, { vp: opts.phone ? 'mobile' : 'desktop', pageDir: dir, quality: 80, blocks: BLOCKS, scripts });
  const during = asked.filter((a) => a.at >= start).map((a) => a.url);
  const after = await classesOf(p);
  const popupAfter = opts.popup ? await p.evaluate(() => getComputedStyle(document.getElementById('late-popup') as HTMLElement).opacity) : null;
  await p.context().close();
  return { r, before, after, during, dir, popupAfter };
}

const REPORT = 'https://api.intelligems.io/v3/track';
/** How many times the page leaves, half by navigation and half by a redirect of its own. */
const LEAVINGS = 8;

/**
 * As in every capture (src/capture-page.ts): the tool's reports of our visit never leave the browser, whether
 * sent by fetch, by a fetch kept alive past the page or by a beacon, and the tool's script and its other
 * addresses still load. A report sent as the page loads meets whichever layer of the guard is in place first;
 * one sent once the page is up meets Chromium's own list, before any route; as the page navigates away, the
 * list stops the beacon a route can miss. The browser's only way out is a local proxy that writes down every
 * connection it is asked for and refuses it, so "left the browser" is measured, and nothing reaches anyone.
 * Here the guard is the newest route, so Playwright asks it first; in a capture it is the oldest, and every
 * newer route falls back for what it does not stop itself, which comes to the same.
 */
async function reports(): Promise<void> {
  const OTHER = 'https://api.intelligems.io/v2/components/onsite-upsell/resolve-products';
  const left: string[] = [];
  const proxy = http.createServer((req, res) => {
    left.push(`${req.method} ${req.url}`);
    res.writeHead(403).end();
  });
  proxy.on('connect', (req, socket) => {
    socket.on('error', () => {});
    left.push(`CONNECT ${req.url}`);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  proxy.on('clientError', (_e, socket) => socket.destroy());
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', () => resolve()));
  const browser = await chromium.launch({ proxy: { server: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` } });
  const visit = async (html: string, leave: (p: Page) => Promise<unknown>) => {
    const seen: string[] = [];
    const context = await browser.newContext();
    await context.route('**/*', (route) => {
      const u = route.request().url();
      seen.push(u);
      if (u === `${ORIGIN}/`) return route.fulfill({ status: 200, contentType: 'text/html', body: html });
      if (u.startsWith(ORIGIN)) return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Another page</p>' });
      if (u === TOOL) return route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export {};' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    const guard = await blockTestReports(context);
    const p = await context.newPage();
    await p.goto(`${ORIGIN}/`, { waitUntil: 'load' });
    await p.waitForLoadState('networkidle').catch(() => {});
    await leave(p);
    await p.waitForTimeout(1000);
    await context.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { seen, blocked: guard.blocked, byRoute: guard.byRoute };
  };
  const body = `JSON.stringify({ Detail: { eventType: 'page_view', preview: 'false' } })`;
  try {
    {
      const before = left.length;
      const html = `<!doctype html><html><body><p>Shop</p><script type="module" src="${TOOL}"></script><script>
        fetch('${REPORT}', { method: 'POST', body: ${body} }).catch(() => {});
        fetch('${REPORT}', { method: 'POST', body: ${body}, keepalive: true }).catch(() => {});
        navigator.sendBeacon('${REPORT}', ${body});
        fetch('${OTHER}', { method: 'POST', body: '{}' }).catch(() => {});
      </script></body></html>`;
      const { seen, blocked, byRoute } = await visit(html, async () => {});
      const out = left.slice(before);
      const past = seen.filter((u) => u.startsWith(REPORT)).length;
      note(
        "as the page loads, the tool's reports are stopped (fetch, kept-alive fetch, beacon); its script and other addresses load",
        blocked === 3 && past === 0 && out.length === 0 && seen.includes(TOOL) && seen.includes(OTHER),
        `stopped ${blocked} (the route ${byRoute}, Chromium's list ${blocked - byRoute}) · past the route: ${past} · left the browser: ${out.join(', ') || 'nothing'} · script ${seen.includes(TOOL) ? 'loaded' : 'missing'} · other address ${seen.includes(OTHER) ? 'loaded' : 'missing'}`,
      );
    }
    {
      // As Intelligems' own script does: it sends its reports a moment after the page is up.
      const before = left.length;
      const html = `<!doctype html><html><body><p>Shop</p><script>
        setTimeout(() => {
          navigator.sendBeacon('${REPORT}', ${body});
          fetch('${REPORT}', { method: 'POST', body: ${body}, keepalive: true }).catch(() => {});
        }, 800);
      </script></body></html>`;
      const { seen, blocked, byRoute } = await visit(html, (p) => p.waitForTimeout(800));
      const out = left.slice(before);
      const past = seen.filter((u) => u.startsWith(REPORT)).length;
      note(
        "once the page is up, Chromium's own list stops the reports before any route sees them",
        blocked === 2 && byRoute === 0 && past === 0 && out.length === 0,
        `stopped ${blocked} (the route ${byRoute}, Chromium's list ${blocked - byRoute}) · past the route: ${past} · left the browser: ${out.join(', ') || 'nothing'}`,
      );
    }
    {
      const before = left.length;
      const html = `<!doctype html><html><body><p>Shop</p><script>
        addEventListener('pagehide', () => {
          navigator.sendBeacon('${REPORT}', ${body});
          fetch('${REPORT}', { method: 'POST', body: ${body}, keepalive: true }).catch(() => {});
        });
      </script></body></html>`;
      for (let i = 0; i < LEAVINGS; i++) {
        await visit(html, (p) => (i % 2 ? p.evaluate(() => location.replace('/next')).catch(() => {}) : p.goto(`${ORIGIN}/next`, { waitUntil: 'load' })));
      }
      const out = left.slice(before);
      note(
        `as the page goes (${LEAVINGS} times, by navigation and by its own redirect), no report leaves the browser`,
        out.length === 0,
        out.length ? `left the browser: ${out.join(', ')}` : 'nothing left the browser',
      );
    }
  } finally {
    await browser.close();
    proxy.close();
  }
}

async function main(): Promise<void> {
  await rm(DIR, { recursive: true, force: true });
  // No host can be looked up: a request that slipped past every route would fail here, never reach anyone.
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
  try {
    {
      const name = 'Sisterly: the tool gave us the variation; both versions pictured';
      const { r, before, after, during, dir } = await run(browser, name, { assign: 'ig-h1-b' });
      const files = r.versions.map((v) => v.file);
      const sizes = await Promise.all(files.map(async (f) => (f ? (await stat(path.join(dir, f)).catch(() => null))?.size ?? 0 : 0)));
      const bytes = await Promise.all(files.map((f) => (f ? readFile(path.join(dir, f)) : Promise.resolve(Buffer.alloc(0)))));
      const ok = r.versions.length === 2
        && r.versions.every((v) => v.ref === 'b1' && v.viewport === 'desktop' && v.experimentId === SISTERLY.experience && v.width > 0 && v.height > 0 && !v.error)
        && r.versions[0].variationId === SISTERLY.control && r.versions[0].text.startsWith('Doctor Formulated Supplement for Women') && !r.versions[0].captured
        && r.versions[1].variationId === SISTERLY.variation && r.versions[1].text.startsWith('Doctor Formulated Multivitamin for Women') && r.versions[1].captured
        && sizes.every((s) => s > 1000) && !bytes[0].equals(bytes[1])
        && files.every((f) => /^versions\/d-01-[0-9a-f]{8}-[12]\.jpg$/.test(f ?? ''));
      note(name, ok, `${r.versions.map((v) => `${v.file} "${v.text.slice(0, 40)}"${v.captured ? ' (captured)' : ''}`).join(' | ')} · ${r.notes.join('; ')}`);
      note('Sisterly: the page is put back as the tool left it', JSON.stringify(before) === JSON.stringify(after) && before[0].includes('ig-h1-b'), `${before.join(' / ')} -> ${after.join(' / ')}`);
      note('Sisterly: no request while the versions were pictured', during.length === 0, during.length ? during.join(', ') : 'none');
    }
    {
      const name = 'the tool gave us the control: captured is the control';
      const { r, after } = await run(browser, name, { assign: null });
      note(name, r.versions.length === 2 && r.versions[0].captured && !r.versions[1].captured && !after[0].includes('ig-h1-b'), `${r.versions.map((v) => `${v.variationId.slice(0, 8)}${v.captured ? ' (captured)' : ''}`).join(', ')} · html "${after[0]}"`);
    }
    {
      const name = 'a phone: the block is pictured at the phone width';
      const { r } = await run(browser, name, { assign: 'ig-h1-b', phone: true });
      note(name, r.versions.length === 2 && r.versions.every((v) => v.viewport === 'mobile' && v.width === 390 && /^versions\/m-01-/.test(v.file ?? '')), r.versions.map((v) => `${v.file} ${v.width}x${v.height}`).join(', '));
    }
    {
      const name = 'a popup that opened after the block pictures covers no version';
      const { r, dir, popupAfter } = await run(browser, name, { assign: 'ig-h1-b', phone: true, popup: true });
      // The hero is beige (green 239); under the red popup a picture's green would be near 0.
      const green = await Promise.all(r.versions.map(async (v) => (v.file ? (await sharp(path.join(dir, v.file)).stats()).channels[1].mean : 0)));
      note(name, r.versions.length === 2 && green.every((g) => g > 150) && popupAfter === '1', `green ${green.map((g) => Math.round(g)).join(', ')} · the popup afterwards: opacity ${popupAfter}`);
    }
    const nothing = async (name: string, opts: Parameters<typeof run>[2], said: RegExp | null) => {
      const { r, before, after } = await run(browser, name, opts);
      note(name, r.versions.length === 0 && (said ? r.notes.some((n) => said.test(n)) : r.notes.length === 0) && JSON.stringify(before) === JSON.stringify(after), `${r.versions.length} pictures · ${r.notes.join('; ') || 'no note'}`);
    };
    await nothing('a version that runs code of its own is left alone', { assign: 'ig-h1-b', spec: { js: "document.documentElement.classList.add('ig-h1-b');window.dataLayer=[];" } }, /needs the tool/);
    await nothing('a version that brings its own CSS is left alone', { assign: 'ig-h1-b', spec: { css: '.x{color:red}' } }, /needs the tool/);
    await nothing('a test in preview is never pictured', { assign: null, spec: { preview: true } }, null);
    await nothing('a test for phones is not pictured on a desktop', { assign: null, spec: { devices: ['mobile'] } }, null);
    await nothing('a test on another page is not pictured here', { assign: null, url: `${ORIGIN}/pages/about` }, null);
    await nothing('a class that changes no block of the page: nothing pictured', { assign: null, spec: { js: "document.documentElement.classList.add('ig-other');" } }, /changes no block/);
    await nothing('no testing tool on the page: nothing, and nothing said', { assign: null, script: null }, null);
  } finally {
    await browser.close();
  }
  await reports();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `; failed: ${failed.map((f) => f.name).join('; ')}` : ''}. Pictures in ${DIR}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
