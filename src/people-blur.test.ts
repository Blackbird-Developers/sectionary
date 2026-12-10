// npm test: blurring the people on a page before it is pictured (src/people-blur.ts, docs/SHOPPER-DATA.md), in a real
// browser on pages made here (no network): a review app's widget, a theme's testimonials, an Instagram feed and an
// embedded post are blurred where the people are; the rest of the page, and the review text, are left as they are.
// Without a browser to start, the tests say so and skip.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright';
import { blurPeople, blurPeopleIn } from './people-blur.js';

let browser: Browser | null = null;
let why = '';
before(async () => {
  for (const extra of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      browser = await chromium.launch({ headless: true, ...extra });
      return;
    } catch (e) {
      why = (e as Error).message.split('\n')[0];
    }
  }
});
after(async () => {
  await browser?.close();
});

async function open(t: TestContext, html: string): Promise<Page | null> {
  if (!browser) {
    t.skip(`no browser could start: ${why}`);
    return null;
  }
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript('globalThis.__name = globalThis.__name || ((f) => f)');
  await page.setContent(`<!doctype html><html><head><style>body{margin:0;font:16px sans-serif} img{display:block}</style></head><body>${html}</body></html>`);
  await page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)');
  return page;
}

const PHOTO = (w = 300, h = 300) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#c96"/></svg>`)}`;
/** Whether the element shows blurred: a filter on it or on any element around it (a filter is drawn over all it holds). */
const blurred = (page: Page, selector: string) => page.$eval(selector, (el) => {
  for (let e: Element | null = el; e; e = e.parentElement) if (/blur\(/.test(getComputedStyle(e).filter)) return true;
  return false;
});

const PAGE = `
<section data-secref="hero" class="hero"><h1>Glow serum</h1><img id="hero-img" src="${PHOTO(1200, 500)}"><p id="hero-copy">Jane Smith founded us in 2019</p></section>
<section data-secref="reviews" id="shopify-section-judgeme">
  <div class="jdgm-widget jdgm-review-widget">
    <h2 id="rev-heading">Customer Reviews</h2>
    <div class="jdgm-rev">
      <span class="jdgm-rev__icon">JD</span><span class="jdgm-rev__author" id="judgeme-author">Jane D.</span>
      <span class="jdgm-rev__buyer-badge">Verified Buyer</span>
      <div class="jdgm-rev__body" id="rev-body">Lovely texture, my skin feels great.</div>
      <div class="jdgm-rev__pics"><img id="rev-photo" src="${PHOTO()}"></div>
      <span id="stars"><img id="star" src="${PHOTO(16, 16)}"></span>
    </div>
  </div>
</section>
<section data-secref="testimonials" class="section-testimonials">
  <div class="slide"><img id="t-avatar" class="customer-photo" src="${PHOTO(120, 120)}"><blockquote id="t-quote">Best purchase this year.</blockquote><p><strong id="t-name">Mark Thompson</strong></p>
  <a href="/reviews" id="t-link">Read More</a></div>
</section>
<section data-secref="insta" class="instafeed-section"><h2>Follow us @glowbrand</h2><div class="grid"><img id="ig-1" src="${PHOTO()}"><img id="ig-2" src="${PHOTO()}"></div><span id="ig-handle">@sarah.k</span></section>
<section data-secref="post"><blockquote class="instagram-media" id="ig-embed">A post</blockquote></section>
<section data-secref="team" class="team"><img id="founder" src="${PHOTO()}"><p id="founder-name">Ana Lopez, founder</p></section>
`;

test("reviewers' names, avatars and photos are blurred; the review text, the stars and the rest of the page are not", async (t) => {
  const page = await open(t, PAGE);
  if (!page) return;
  const count = await blurPeople(page);
  assert.ok(count.names >= 3 && count.photos >= 4, JSON.stringify(count));
  // Review app (Judge.me's own class names, and the generic pass)
  assert.ok(await blurred(page, '#judgeme-author'));
  assert.ok(await blurred(page, '.jdgm-rev__icon'), 'the initials avatar');
  assert.ok(await blurred(page, '#rev-photo'));
  assert.equal(await blurred(page, '#rev-body'), false, 'the review text stays readable: it shows the layout');
  assert.equal(await blurred(page, '#star'), false, 'stars are small: kept');
  assert.equal(await blurred(page, '#rev-heading'), false);
  // A theme's testimonials, found by the section's name
  assert.ok(await blurred(page, '#t-avatar'));
  assert.ok(await blurred(page, '#t-name'));
  assert.equal(await blurred(page, '#t-quote'), false);
  assert.equal(await blurred(page, '#t-link'), false, 'a link label is not a person');
  // A customer gallery and an embedded post
  assert.ok(await blurred(page, '#ig-1'));
  assert.ok(await blurred(page, '#ig-2'));
  assert.ok(await blurred(page, '#ig-handle'));
  assert.ok(await blurred(page, '#ig-embed'));
  // Not about customers: the hero, and founders and staff (owner's question 2)
  assert.equal(await blurred(page, '#hero-img'), false);
  assert.equal(await blurred(page, '#hero-copy'), false);
  assert.equal(await blurred(page, '#founder'), false);
  assert.equal(await blurred(page, '#founder-name'), false);
  await page.close();
});

test("a review widget that loads late is caught: by the style sheet at once, by the block's own pass for the rest", async (t) => {
  const page = await open(t, `<section data-secref="r" class="product-reviews"><div id="slot"></div></section>`);
  if (!page) return;
  await blurPeople(page);
  await page.evaluate((src) => {
    document.getElementById('slot')!.innerHTML = `<div class="oke-w-review"><span class="oke-w-reviewer-name" id="oke">Sam K</span>
      <div class="r-card"><span id="plain-name">Priya Patel</span><img id="late-photo" src="${src}"></div></div>`;
  }, PHOTO());
  assert.ok(await blurred(page, '#oke'), "Okendo's own class: the style sheet blurs it with no second pass");
  assert.equal(await blurred(page, '#plain-name'), false, 'not yet marked');
  await blurPeopleIn(page, 'r');
  assert.ok(await blurred(page, '#plain-name'));
  assert.ok(await blurred(page, '#late-photo'));
  await page.close();
});

test("a page with no people sections is left exactly as it was", async (t) => {
  const page = await open(t, `<section data-secref="a" class="image-with-text"><img id="i" src="${PHOTO()}"><h2>Made in Italy</h2><p id="p">Giulia Rossi</p></section>`);
  if (!page) return;
  const count = await blurPeople(page);
  assert.deepEqual(count, { names: 0, photos: 0, frames: 0 });
  assert.equal(await blurred(page, '#i'), false);
  assert.equal(await blurred(page, '#p'), false);
  await page.close();
});

test("a reviewer's whole profile is blurred (age range, gender, wellness concern), not the filters or the sort control", async (t) => {
  const arrow = `url("${PHOTO(60, 60)}")`;
  const page = await open(t, `<section data-secref="okendo" class="product-reviews">
    <div class="oke-w-reviews-controls"><select id="sort" class="oke-select" style="width:200px;height:44px;background-image:${arrow}"><option>Most Recent</option></select>
      <div class="oke-w-reviews-filter"><span id="filter-age">Age Range</span></div></div>
    <ul><li class="oke-w-reviews-list-item"><div class="oke-w-review">
      <div class="oke-w-review-side"><div class="oke-w-review-reviewer"><span id="o-name">Sheila M. M.</span><div id="o-verified">Verified Buyer</div></div>
        <div class="oke-w-review-selectAttributes"><div><strong id="o-age-label">Age Range</strong> : <span id="o-age">65+</span></div></div></div>
      <div class="oke-w-review-main"><p id="o-title">Easy &amp; Effective</p><p id="o-body">I usually take half a packet.</p></div>
    </div></li></ul>
  </section>
  <section data-secref="generic" class="reviews-section"><h2>Reviews</h2><div class="review-card">
    <div class="who"><b id="g-name">Debra L.</b><div class="facts"><p id="g-age">Age: 35 - 44</p><p id="g-concern">Wellness Concern: Sleep, Immunity</p><p id="g-skin">Skin type: Dry</p></div></div>
    <p id="g-body">Best sleep support I have tried.</p></div></section>`);
  if (!page) return;
  await blurPeople(page);
  for (const id of ['#o-name', '#o-verified', '#o-age-label', '#o-age']) assert.ok(await blurred(page, id), `${id} (Okendo's reviewer column)`);
  for (const id of ['#g-name', '#g-age', '#g-concern', '#g-skin']) assert.ok(await blurred(page, id), `${id} (found by its label)`);
  for (const id of ['#o-title', '#o-body', '#g-body']) assert.equal(await blurred(page, id), false, `${id}: the review itself stays readable`);
  assert.equal(await blurred(page, '#sort'), false, 'a sort control with a background arrow is not a photo');
  assert.equal(await blurred(page, '#filter-age'), false, 'a filter labelled Age Range is not a profile');
  await page.close();
});
