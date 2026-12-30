// A test whose versions are other pages (src/ab-page-versions.ts): the page it runs on and each version's address.
// No browser: src/ab-pin-check.ts opens the pages, on a store of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AbChange, AbExperiment } from '../web/src/contracts/ab-tests.js';
import { templateView } from './ab-intelligems.js';
import { addressOf, movedTo, pagePlan, planAt, samePageAddress, templateFits } from './ab-page-versions.js';

const experiment = (versions: AbChange[][], over: Partial<AbExperiment> = {}): AbExperiment => ({
  id: 'e1', name: 'Test', type: 'redirect', toolType: 'redirect', preview: false, pages: [],
  audience: { countries: [], excludedCountries: [], devices: [], rules: [] },
  variations: versions.map((changes, k) => ({ id: `v${k + 1}`, name: k ? `New ${k}` : 'Control', control: k === 0, share: 50, changes })),
  ...over,
});
const redirect = (from: string | null, to: string | null): AbChange => ({ kind: 'redirect', from, to });

test('an address a test names: a whole address or a path of the store, never a word, never a private page', () => {
  assert.equal(addressOf('https://www.craftmix.com/pages/variety-bundle/', 'craftmix.com'), 'https://www.craftmix.com/pages/variety-bundle');
  assert.equal(addressOf('pages/epdp-2', 'clevrblends.com'), 'https://clevrblends.com/pages/epdp-2');
  assert.equal(addressOf('/pages/blackberry-build-your-bundle-55', 'gruns.co'), 'https://gruns.co/pages/blackberry-build-your-bundle-55');
  assert.equal(addressOf('http://x.test/products/a#top', 'x.test'), 'http://x.test/products/a');
  assert.equal(addressOf('/pages/a', 'x.test', 'http://x.test'), 'http://x.test/pages/a');
  for (const word of ['rmktest', '', null, 'javascript:alert(1)', '/cart', 'https://x.test/account/orders']) assert.equal(addressOf(word, 'x.test'), null, String(word));
  assert.equal(samePageAddress('https://www.x.test/pages/a/', 'https://x.test/pages/a'), true);
  assert.equal(samePageAddress('https://x.test/?view=b', 'https://x.test/'), false);
});

test('a store that moved to another address: its pages are asked for there, a redirect of one page is not a move', () => {
  // Cocofloss, 16 Dec 2026: the same page, on cocolab.com.
  const asked = 'https://cocofloss.com/products/delightful-mint-cocofloss';
  assert.equal(movedTo(asked, 'https://cocolab.com/products/delightful-mint-cocofloss'), 'https://cocolab.com');
  assert.equal(movedTo('http://x.test/pages/a/?ref=1', 'https://www.y.test/pages/a?ref=1'), 'https://www.y.test');
  assert.equal(movedTo(asked, 'https://www.cocofloss.com/products/delightful-mint-cocofloss'), null, 'www is no move');
  assert.equal(movedTo(asked, 'https://cocolab.com/'), null, 'another page of the new site');
  assert.equal(movedTo('https://www.craftmix.com/pages/variety-bundle', 'https://www.craftmix.com/products/variety-pack'), null);
  assert.equal(movedTo(asked, 'about:blank'), null);
  const plan = pagePlan(experiment([[{ kind: 'template', template: 'product', view: null }], [{ kind: 'template', template: 'product', view: 'floss-refresh' }]], {
    type: 'theme', pages: [{ on: 'path', match: 'equals', value: '/products/delightful-mint-cocofloss' }],
  }), 'cocofloss.com');
  assert.ok('versions' in plan);
  assert.deepEqual(planAt(plan, 'cocofloss.com', 'https://cocolab.com').versions.map((v) => v.url),
    ['https://cocolab.com/products/delightful-mint-cocofloss', 'https://cocolab.com/products/delightful-mint-cocofloss?view=floss-refresh']);
  // An address the test gives in full on the old host moves too; one on a site of the store's beside it stays.
  const lp = pagePlan(experiment([[], [redirect('https://www.x.test/pages/a', 'https://get.x.test/b')], [redirect('/pages/a', '/pages/c')]]), 'x.test');
  assert.ok('versions' in lp);
  assert.deepEqual(planAt(lp, 'x.test', 'https://y.test').versions.map((v) => v.url), ['https://y.test/pages/a', 'https://get.x.test/b', 'https://y.test/pages/c']);
});

test('a redirect: its "from" page, the page itself for the version that sends nowhere, the destination for the others', () => {
  // Craft Mix, 9 Dec 2026.
  const craft = experiment([[], [redirect('https://www.craftmix.com/pages/variety-bundle', 'https://www.craftmix.com/products/variety-pack')]]);
  assert.deepEqual(pagePlan(craft, 'craftmix.com'), {
    kind: 'redirect', page: 'https://www.craftmix.com/pages/variety-bundle',
    versions: [{ id: 'v1', url: 'https://www.craftmix.com/pages/variety-bundle', original: true }, { id: 'v2', url: 'https://www.craftmix.com/products/variety-pack', original: false }],
  });
  // Gruns: one version sends two pages elsewhere; the page is the first, and its own destination.
  const gruns = experiment([[], [redirect('/pages/glp1-blackberry-build-your-bundle-55', 'https://gruns.co/pages/glp1-blackberry-flip-to-win-55'), redirect('/pages/blackberry-build-your-bundle-55', 'https://gruns.co/pages/blackberry-flip-to-win-55')]]);
  const g = pagePlan(gruns, 'gruns.co');
  assert.ok('versions' in g && g.page === 'https://gruns.co/pages/glp1-blackberry-build-your-bundle-55' && g.versions[1].url === 'https://gruns.co/pages/glp1-blackberry-flip-to-win-55');
  // Walk Fulton: a landing-page site of the store's own is the store's; "rmktest" is no address.
  const lp = experiment([[], [redirect('https://www.walkfulton.com/blogs/learn/best-insoles', 'https://get.walkfulton.com/comfortqueen-pmax')]]);
  assert.ok('versions' in pagePlan(lp, 'walkfulton.com'));
  assert.deepEqual(pagePlan(experiment([[], [redirect('rmktest', 'https://www.walkfulton.com/collections/all-products')]]), 'walkfulton.com'), { note: 'a redirect from "rmktest", which is not an address' });
  // Beam: the store's home page lands on another host, where its pages are.
  const beam = experiment([[], [redirect('https://shopbeam.com/pages/glow-jenn-founder-story', 'https://shopbeam.com/products/glow-by-jenn-todryk')]]);
  assert.match((pagePlan(beam, 'beamtlc.com') as { note: string }).note, /another site \(shopbeam\.com\)/);
  assert.ok('versions' in pagePlan(beam, 'beamtlc.com', ['shopbeam.com']));
  // Never: another site, a test of prices, one in preview, one with too many versions.
  assert.ok('note' in pagePlan(experiment([[], [redirect('/pages/a', 'https://elsewhere.test/b')]]), 'x.test'));
  assert.ok('note' in pagePlan(experiment([[], [redirect('/pages/a', '/pages/b'), { kind: 'price' }]]), 'x.test'));
  assert.ok('note' in pagePlan(experiment([[], [redirect('/pages/a', '/pages/b')]], { preview: true }), 'x.test'));
  assert.ok('note' in pagePlan(experiment([[], [redirect('/pages/a', '/pages/b')], [], [], []]), 'x.test'));
});

test("a template: the home page's, by Shopify's ?view=; a page or product template on the page its rules name, else none", () => {
  assert.equal(templateView('index.video_index_1796164395666.json'), 'video_index_1796164395666');
  assert.equal(templateView('page.biotic-5rw-v2.json'), 'biotic-5rw-v2');
  assert.equal(templateView('page.fulton-houseshoe-2026-12-02.liquid'), 'fulton-houseshoe-2026-12-02');
  for (const usual of ['index.json', 'product', '', null, 'page.a b.json']) assert.equal(templateView(usual), null, String(usual));
  // Once Upon a Farm, 9 Dec 2026.
  const farm = experiment([[{ kind: 'template', template: 'index', view: null }], [{ kind: 'template', template: 'index', view: 'video_index_1796164395666' }, { kind: 'script' }]], { type: 'theme' });
  assert.deepEqual(pagePlan(farm, 'onceuponafarmorganics.com'), {
    kind: 'template', page: 'https://onceuponafarmorganics.com/',
    versions: [{ id: 'v1', url: 'https://onceuponafarmorganics.com/', original: true }, { id: 'v2', url: 'https://onceuponafarmorganics.com/?view=video_index_1796164395666', original: false }],
  });
  // Beam's page template; and a reading from before the template's name was kept.
  assert.match((pagePlan(experiment([[{ kind: 'template', template: 'page', view: 'biotic-5rw' }], [{ kind: 'template', template: 'page', view: 'biotic-5rw-v2' }]]), 'x.test') as { note: string }).note, /page template runs on the pages that use it/);
  assert.match((pagePlan(experiment([[{ kind: 'template', template: 'index' }], [{ kind: 'template', template: 'index' }]]), 'x.test') as { note: string }).note, /left for the next pass/);
  // Cocofloss, 14 Dec 2026: a product template on chosen products, whose pages the tests pass found (src/ab-products.ts).
  const coco = experiment([[{ kind: 'template', template: 'product', view: null }], [{ kind: 'template', template: 'product', view: 'floss-refresh' }]], {
    type: 'theme', pages: [{ on: 'path', match: 'equals', value: '/products/cherry-dental-floss' }, { on: 'path', match: 'equals', value: '/products/mint-floss' }],
  });
  assert.deepEqual(pagePlan(coco, 'cocofloss.com', ['cocolab.com'], 'https://cocolab.com'), {
    kind: 'template', page: 'https://cocolab.com/products/cherry-dental-floss',
    versions: [{ id: 'v1', url: 'https://cocolab.com/products/cherry-dental-floss', original: true }, { id: 'v2', url: 'https://cocolab.com/products/cherry-dental-floss?view=floss-refresh', original: false }],
  });
  // Still none where its products were not found, nor on a page of the wrong kind.
  assert.match((pagePlan({ ...coco, pages: [{ on: 'product', match: 'equals', value: 'chosen products' }] }, 'cocofloss.com') as { note: string }).note, /product template runs on the pages that use it, and the test names none/);
  assert.ok('note' in pagePlan({ ...coco, pages: [{ on: 'path', match: 'equals', value: '/pages/about' }] }, 'cocofloss.com'));
  assert.ok('note' in pagePlan({ ...coco, pages: [{ on: 'path', match: 'starts-with', value: '/products/' }] }, 'cocofloss.com'));
});

test("a theme: the home page, and Shopify's theme preview for the version that is not the live theme", () => {
  // Begin Health, 9 Dec 2026. Shopify's own robots.txt leaves its theme previews out: the visit decides, not this.
  const begin = experiment([[{ kind: 'theme', theme: '146430296262' }], [{ kind: 'theme', theme: '157524820166' }]], { type: 'theme' });
  assert.deepEqual(pagePlan(begin, 'beginhealth.com'), {
    kind: 'theme', page: 'https://beginhealth.com/',
    versions: [{ id: 'v1', url: 'https://beginhealth.com/', original: true }, { id: 'v2', url: 'https://beginhealth.com/?preview_theme_id=157524820166', original: false }],
  });
  assert.equal((pagePlan(experiment([[], [{ kind: 'theme', theme: '1' }, redirect('/a', '/b')]]), 'x.test') as { note: string }).note, 'a test that changes the address and the template or theme at once is left alone');
  assert.equal((pagePlan(experiment([[], [{ kind: 'script' }]]), 'x.test') as { note: string }).note, 'not a test of other pages');
});

test('a template test that names no page: planned on the page a person answered with, where its template can show', () => {
  // Art, 30 Dec 2026: ten open tests of a template on every page of a kind had no links, and no page to picture.
  const pdp = experiment([[{ kind: 'template', template: 'product', view: null }], [{ kind: 'template', template: 'product', view: 'pdp-v2' }]], { type: 'theme' });
  assert.match((pagePlan(pdp, 'x.test') as { note: string }).note, /names none of them/);
  assert.deepEqual(pagePlan(pdp, 'x.test', [], undefined, 'https://x.test/products/serum'), {
    kind: 'template', page: 'https://x.test/products/serum',
    versions: [{ id: 'v1', url: 'https://x.test/products/serum', original: true }, { id: 'v2', url: 'https://x.test/products/serum?view=pdp-v2', original: false }],
  });
  for (const no of ['https://x.test/', 'https://x.test/collections/all', 'https://x.test/products/', 'https://x.test/cart', 'https://elsewhere.test/products/serum', 'rmktest']) {
    assert.ok('note' in pagePlan(pdp, 'x.test', [], undefined, no), no);
  }
  assert.equal(templateFits('product', 'https://x.test/products/serum'), true);
  assert.equal(templateFits('page', 'https://x.test/products/serum'), false);
  // Each kind on its own pages only, and a kind with no page of its own on none (a wrong page costs real visits).
  const fits: [string, string, boolean][] = [
    ['product', '/products/serum', true], ['product', '/products/', false], ['product', '/collections/all/products/serum', false],
    ['collection', '/collections/all', true], ['collection', '/collections/all/vegan', true], ['collection', '/collections/all/products/serum', false],
    ['page', '/pages/about', true], ['page', '/pages/', false],
    ['blog', '/blogs/news', true], ['blog', '/blogs/news/tagged/tea', true], ['blog', '/blogs/news/hello', false],
    ['article', '/blogs/news/hello', true], ['article', '/blogs/news', false], ['article', '/blogs/news/tagged', false],
    ['gift_card', '/pages/gift', false], ['404', '/products/serum', false], ['list-collections', '/products/serum', false], ['gift_card', '/', false],
  ];
  for (const [type, path, yes] of fits) assert.equal(templateFits(type, `https://x.test${path}`), yes, `${type} on ${path}`);
  assert.ok('note' in pagePlan(experiment([[{ kind: 'template', template: 'gift_card', view: null }], [{ kind: 'template', template: 'gift_card', view: 'v2' }]], { type: 'theme' }), 'x.test', [], undefined, 'https://x.test/pages/gift'), 'a gift card template is planned on no page');
  // A test that names its page stays there, whatever page the answer gave.
  const named = experiment([[{ kind: 'template', template: 'product', view: null }], [{ kind: 'template', template: 'product', view: 'pdp-v2' }]], {
    type: 'theme', pages: [{ on: 'path', match: 'equals', value: '/products/mint' }],
  });
  assert.equal((pagePlan(named, 'x.test', [], undefined, 'https://x.test/products/serum') as { page: string }).page, 'https://x.test/products/mint');
  // And the home page's template on the home page.
  const index = experiment([[{ kind: 'template', template: 'index', view: null }], [{ kind: 'template', template: 'index', view: 'video' }]], { type: 'theme' });
  assert.equal((pagePlan(index, 'x.test', [], undefined, 'https://x.test/products/serum') as { page: string }).page, 'https://x.test/');
});
