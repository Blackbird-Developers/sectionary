// npm test   (node:test via tsx)
// The Intelligems reader against the two stores checked by hand for the A/B test tracking
// brief, as the tests pass read them on 2026-12-04 (fixtures/ab-tests/, trimmed, with a fake
// storefront token): Sisterly running one headline test, Spacegoods running none but still
// naming seven earlier experiments in four groups.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classesAdded, extractIntelligemsConfig, findIntelligemsScript, intelligemsType, readIntelligems } from './ab-intelligems.js';
import { configHash, cookStringLiteral, isTestReport, REDACTED, stripSecrets, testingToolsIn } from './ab-tools.js';

const fixture = (host: string, file: string) => readFileSync(new URL(`../fixtures/ab-tests/${host}/${file}`, import.meta.url), 'utf8');
const FAKE_TOKEN = 'fake0000fake0000fake0000fake0000';
/** Every property name in a value, however deep. */
const keysOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.flatMap(keysOf) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keysOf(x)]) : [];

function read(host: string, pageUrl: string) {
  const html = fixture(host, 'home.html');
  const scriptUrl = findIntelligemsScript(html, pageUrl);
  assert.ok(scriptUrl, `${host}: the Intelligems script is found on the page`);
  const reading = readIntelligems({ script: fixture(host, 'bundle.js'), scriptUrl, html });
  assert.ok(reading, `${host}: the configuration is read`);
  return reading;
}

test('Sisterly: one live headline test on the home page, for Ireland and the UK, 50/50, both headlines', () => {
  const r = read('sisterlylab.com', 'https://sisterlylab.com/');
  assert.equal(r.tool, 'intelligems');
  assert.equal(r.scriptUrl, 'https://cdn.intelligems.io/esm/35ea50811ed0/bundle.js');
  assert.equal(r.build, '1794841912');
  assert.equal(r.experiments.length, 1);
  const [exp] = r.experiments;
  assert.equal(exp.id, 'bd7e5303-3ad4-4e41-9a9b-feccaecdb9c0');
  assert.equal(exp.type, 'content');
  assert.equal(exp.toolType, 'content/onsiteEdits');
  assert.equal(exp.preview, false);
  assert.deepEqual(exp.pages, [{ on: 'path', match: 'equals', value: '/' }]);
  assert.deepEqual(exp.audience, { countries: ['IE', 'GB'], excludedCountries: [], devices: [], rules: [] });
  assert.deepEqual(exp.variations.map((v) => [v.name, v.control, v.share]), [['Control: Supplement', true, 50], ['Multivitamin', false, 50]]);
  assert.deepEqual(exp.variations[0].changes, [], 'the control changes nothing');
  assert.deepEqual(exp.variations[1].changes, [
    { kind: 'class', on: 'html', className: 'ig-h1-b' },
    { kind: 'text', from: ['Doctor Formulated Supplement for Women'], to: ['Doctor Formulated Multivitamin for Women'] },
  ]);
  // The one exclusion group names two experiments that are not live: traces of earlier tests.
  assert.deepEqual(r.traces, [
    { id: '593b76ae-3bba-476d-a10b-d29626b1b246', group: 'Double Running Test' },
    { id: '64bf9a70-c0e7-4de6-bff1-120e620f9188', group: 'Double Running Test' },
  ]);
});

test('Spacegoods: the tool is there with nothing live, and seven experiments are still named in four groups', () => {
  const r = read('spacegoods.com', 'https://spacegoods.com/en-eu');
  assert.equal(r.scriptUrl, 'https://cdn.intelligems.io/esm/ba64d21e14dc/bundle.js');
  assert.equal(r.build, '1795690491');
  assert.deepEqual(r.experiments, []);
  assert.equal(r.traces.length, 7);
  assert.deepEqual([...new Set(r.traces.map((t) => t.group))].sort(), ['Exclusion of big bet test', 'Glow Dust Testing Group', 'PDP Testing', 'Rainbow Dust Testing Group']);
  // The pound sign arrives escaped inside the script's string literal; it reads as itself.
  assert.equal((r.config.options as { currencyFormat: { symbol: string } }).currencyFormat.symbol, '£');
});

test('no stored record carries the storefront token', () => {
  for (const [host, url] of [['sisterlylab.com', 'https://sisterlylab.com/'], ['spacegoods.com', 'https://spacegoods.com/en-eu']]) {
    const raw = extractIntelligemsConfig(fixture(host, 'bundle.js'));
    assert.equal(raw?.storefrontToken, FAKE_TOKEN, `${host}: the fixture does carry one`);
    const r = read(host, url);
    const stored = JSON.stringify(r);
    assert.ok(!stored.includes(FAKE_TOKEN), `${host}: the token is gone`);
    assert.deepEqual(keysOf(r).filter((k) => /token/i.test(k)), [], `${host}: no key named like a token is left`);
    assert.equal(r.configHash, configHash(r.config), 'the hash is of what is kept');
  }
});

test('secrets are stripped wherever they are, and the same configuration hashes the same', () => {
  // Fakes put together at run time, so the repository's secret scan (gitleaks) has no literal to take for a real one.
  const fake = 'f00d'.repeat(8);
  const fakeShopify = ['shpat', 'f00d'.repeat(8)].join('_');
  const config = {
    storefrontToken: fake,
    nested: { apiKey: 'k-1111111111', keep: 'country' },
    options: { javascript: `fetch('/x', { headers: { 'X-Token': '${fake}' } }); var k = '${fakeShopify}';` },
    audiences: [{ filters: [{ expression: [{ query: { key: 'country', value: 'IE' } }] }] }],
  };
  const clean = stripSecrets(config);
  assert.equal('storefrontToken' in clean, false);
  assert.equal('apiKey' in clean.nested, false);
  assert.equal(clean.nested.keep, 'country', 'a field called key is not a secret');
  assert.equal(clean.audiences[0].filters[0].expression[0].query.key, 'country');
  assert.ok(!clean.options.javascript.includes(fake), 'the token copied into a script is blanked');
  assert.ok(!clean.options.javascript.includes('shpat_'), 'a Shopify admin token is blanked by its shape');
  assert.ok(clean.options.javascript.includes(REDACTED));
  assert.equal(configHash({ a: 1, b: [1, 2] }), configHash({ b: [1, 2], a: 1 }), 'key order does not change the hash');
});

test('a string literal is turned back into its text without running anything', () => {
  const bs = '\\';
  // In the script: {"a":"\\u00a3","b":"x\\"y","c":"\`"} between backticks. As text: {"a":"£","b":"x\"y","c":"`"}.
  const source = `{"a":"${bs}${bs}u00a3","b":"x${bs}${bs}"y","c":"${bs}\`"}`;
  assert.equal(cookStringLiteral(source, '`'), `{"a":"${bs}u00a3","b":"x${bs}"y","c":"\`"}`);
  assert.deepEqual(JSON.parse(cookStringLiteral(source, '`')!), { a: '£', b: 'x"y', c: '`' });
  assert.equal(cookStringLiteral('{"a":"${evil()}"}', '`'), null, 'a template with code in it is not text');
  assert.equal(cookStringLiteral(`it${bs}'s`, "'"), "it's");
});

test('the script is found by its address, escaped or not, and only Intelligems is read', () => {
  assert.equal(findIntelligemsScript('<script src="//cdn.intelligems.io/esm/abc/bundle.js"></script>', 'https://shop.example/'), 'https://cdn.intelligems.io/esm/abc/bundle.js');
  assert.equal(findIntelligemsScript('{"src":"https:\\/\\/cdn.intelligems.io\\/esm\\/abc\\/bundle.js"}', 'https://shop.example/'), 'https://cdn.intelligems.io/esm/abc/bundle.js');
  assert.equal(findIntelligemsScript('<p>We love Intelligems</p>', 'https://shop.example/'), null);
  assert.deepEqual(testingToolsIn('<script src="https://cdn.intelligems.io/esm/abc/bundle.js"></script><script src="https://cdn.optimizely.com/js/123.js"></script>'), ['intelligems', 'optimizely']);
  assert.deepEqual(testingToolsIn('<p>Our Optimizely and VWO case study</p>'), [], 'a mention is not a tool');
  assert.equal(extractIntelligemsConfig('var a=JSON.parse(`{"x":1}`);'), null, 'a JSON.parse that is not a configuration');
});

test("our browser stops the tool's reports of a visit, and nothing else of the tool (docs/AB-PINNING.md)", () => {
  const stopped = (u: string) => isTestReport(new URL(u));
  assert.equal(stopped('https://api.intelligems.io/v3/track'), true, 'page views and group assignments');
  assert.equal(stopped('https://api.intelligems.io/v3/track?batch=1'), true, 'with a query');
  assert.equal(stopped('https://cdn.intelligems.io/esm/35ea50811ed0/bundle.js'), false, 'the script itself still loads');
  assert.equal(stopped('https://api.intelligems.io/v2/components/onsite-upsell/resolve-products'), false, 'what it puts on the page still loads');
  assert.equal(stopped('https://api.intelligems.io.example.com/v3/track'), false, 'a host that only starts the same');
  assert.equal(stopped('https://shop.example/api.intelligems.io/v3/track'), false, 'the address inside a path');
});

test('the kind of test: price, shipping and offers win over content, so they are never shown by mistake', () => {
  assert.equal(intelligemsType({ type: 'pricing', testTypes: {} }, []), 'price');
  assert.equal(intelligemsType({ type: 'content/onsiteEdits', testTypes: { hasTestPricing: true, hasTestContent: true } }, []), 'price');
  assert.equal(intelligemsType({ type: 'shipping', testTypes: {} }, []), 'shipping');
  assert.equal(intelligemsType({ type: 'content/onsiteEdits', testTypes: { hasTestCampaign: true } }, []), 'offer');
  assert.equal(intelligemsType({ type: 'content/theme', testTypes: { hasTestContentTheme: true } }, []), 'theme');
  assert.equal(intelligemsType({ type: 'content/url', testTypes: {} }, [{ originUrl: '/a', destinationUrl: '/b' }]), 'redirect');
  assert.equal(intelligemsType({ type: 'content/onsiteEdits', testTypes: {} }, []), 'content');
  assert.equal(intelligemsType({}, []), 'unknown');
});

test('what a variation changes: classes, edits, redirects, and code that is not read', () => {
  assert.deepEqual(classesAdded("document.documentElement.classList.add('ig-h1-b');"), { added: [{ on: 'html', className: 'ig-h1-b' }], otherCode: false });
  assert.deepEqual(classesAdded('document.body.classList.add("a", "b"); console.log(1)'), { added: [{ on: 'body', className: 'a' }, { on: 'body', className: 'b' }], otherCode: true });
  const script = `var c=JSON.parse(\`${JSON.stringify({
    storeName: 'x.myshopify.com', storefrontToken: 'f00d'.repeat(8), buildId: 7,
    experiences: [
      { id: 'e1', type: 'content/onsiteEdits', category: 'experiment', isPreview: true, testTypes: { hasTestContent: true } },
      { id: 'e2', type: 'content/url', category: 'experiment', testTypes: { hasTestContentUrl: true } },
      { id: 'p1', type: 'personalization/offer', category: 'personalization', testTypes: {} },
    ],
    variations: [
      { id: 'v1', experienceId: 'e1', name: 'A', percentage: 50, isControl: true },
      { id: 'v2', experienceId: 'e1', name: 'B', percentage: 50, isControl: false },
      { id: 'v3', experienceId: 'e2', name: 'Old', percentage: 70, isControl: true },
      { id: 'v4', experienceId: 'e2', name: 'New', percentage: 30, isControl: false },
    ],
    onsiteEdits: [
      { id: 'o1', variationId: 'v2', find: 'Free shipping over $50', replace: 'Free shipping on everything', querySelectors: ['.banner'] },
      { id: 'o2', variationId: 'v2', onsiteEditType: 'hide', querySelectors: ['.reviews'] },
      { id: 'o3', variationId: 'v2', isImage: true, imageSearchUrl: 'https://cdn.shopify.com/a.jpg', replace: 'https://cdn.shopify.com/b.jpg' },
    ],
    onsiteInjections: [{ id: 'i1', variationId: 'v2', customCss: '.x{color:red}' }],
    redirects: [{ id: 'r1', variationId: 'v4', originUrl: '/products/a', destinationUrl: '/products/a-new', filter: 'matchesExactly' }],
    audiences: [
      { experienceId: 'e1', enabled: true, elseAction: 'randomVariation', filters: [{ action: 'randomVariation', expression: [{ query: { type: 'country', key: 'country', value: 'US', filter: 'equals' } }] }] },
      { experienceId: 'e2', enabled: true, elseAction: 'assignVariation', elseVariationId: 'v3', filters: [
        { priority: 0, action: 'randomVariation', expression: [{ query: { type: 'device', key: 'device', value: 'mobile', filter: 'equals' } }, { query: { type: 'utm', key: 'utm_source', value: 'tiktok', filter: 'equals' } }] },
        { priority: 1, action: 'randomVariation', expression: [{ query: { type: 'country', key: 'country', value: 'CA', filter: 'notEquals' } }, { query: { type: 'cookie', key: 'vip', value: 'secret-value', filter: 'equals' } }] },
        { priority: 2, action: 'assignVariation', variationId: 'v4', expression: [{ query: { type: 'landingPage', key: '', value: '/sale', filter: 'contains' } }] },
      ] },
    ],
    experiencePageTargeting: [
      { experienceId: 'e1', expression: [{ query: { type: 'urlPath', value: '/a/', filter: 'doesNotStartWith' } }] }, // Gruns, 16 Dec 2026
      { experienceId: 'e2', expression: [{ query: { type: 'urlPath', value: '/products/', filter: 'startsWith' } }] },
    ],
    exclusionGroups: [],
  })}\`);`;
  const r = readIntelligems({ script, scriptUrl: 'https://cdn.intelligems.io/esm/x/bundle.js' });
  assert.ok(r);
  assert.deepEqual(r.experiments.map((e) => [e.id, e.type, e.preview]), [['e1', 'content', true], ['e2', 'redirect', false]], 'the personalization is not a test');
  assert.deepEqual(r.experiments[0].pages, [{ on: 'path', match: 'not-starts-with', value: '/a/' }]);
  const [e1, e2] = r.experiments;
  assert.deepEqual(e1.audience.countries, [], 'everyone else takes part too, so the country filter limits nobody');
  assert.deepEqual(e1.variations[1].changes, [
    { kind: 'style' },
    { kind: 'text', from: ['Free shipping over $50'], to: ['Free shipping on everything'] },
    { kind: 'hide', selector: '.reviews' },
    { kind: 'image', from: 'https://cdn.shopify.com/a.jpg', to: 'https://cdn.shopify.com/b.jpg' },
  ]);
  assert.deepEqual(e2.pages, [{ on: 'path', match: 'starts-with', value: '/products/' }]);
  assert.deepEqual(e2.audience, {
    countries: [], excludedCountries: ['CA'], devices: ['mobile'],
    rules: ['UTM source equals tiktok', 'a cookie rule', 'landing page contains /sale: always sees New'],
  });
  assert.ok(!JSON.stringify(r.experiments).includes('secret-value'), "a cookie rule's value is never kept in the experiment");
  assert.deepEqual(e2.variations[1].changes, [{ kind: 'redirect', from: '/products/a', to: '/products/a-new' }]);
  assert.equal(r.build, '7');
});
