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
  await page.route('https://cdn.test/**', (r) => r.abort());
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

test("a heading about customers blurs its own section, never the page around it", async (t) => {
  // Hydrant's landing page, 16 Dec 2026: "Real Customers, Real Results" over videos that had not loaded. The product's
  // photo and the names of its plans came out blurred.
  const page = await open(t, `<div class="b2g2-story">
    <section class="hbs-hero"><h2>Buy 2, Get 2 Free</h2><img id="product" src="${PHOTO(560, 560)}"><h1>Hydration for people sick of gross-tasting electrolytes</h1>
      <div class="plan-card"><span class="plan-name" id="plan">Subscribe &amp; Save</span><b>$35.99</b></div></section>
    <section data-secref="b3"><div><p>On camera, not just in writing</p><h2>Real Customers, Real Results</h2></div><div id="slot"></div></section>
    <div class="stats-strip"><b id="stat">Average Rating</b></div>
    <section class="science"><h2>Same minerals as everyone else</h2><img id="chart" src="${PHOTO()}"></section></div>`);
  if (!page) return;
  assert.deepEqual(await blurPeople(page), { names: 0, photos: 0, frames: 0 });
  for (const id of ['#product', '#plan', '#stat', '#chart']) assert.equal(await blurred(page, id), false, id);
  // Once its customers have loaded, they are blurred, and still nothing else.
  await page.evaluate((src) => { document.getElementById('slot')!.innerHTML = `<div class="card"><img id="customer" src="${src}"><b id="who">Priya Patel</b></div>`; }, PHOTO());
  await blurPeopleIn(page, 'b3');
  for (const id of ['#customer', '#who']) assert.ok(await blurred(page, id), id);
  for (const id of ['#product', '#plan', '#stat', '#chart']) assert.equal(await blurred(page, id), false, id);
  await page.close();
});

test("a heading about customers in a section to itself: the gallery right under it is blurred, a section of its own is not", async (t) => {
  const page = await open(t, `<main><section><h1>Glow serum</h1><img id="product" src="${PHOTO()}"></section>
    <section><h2>As worn by</h2></section><section><div><img id="worn" src="${PHOTO()}"><h3 id="by">Priya Patel</h3></div></section>
    <section><h2>Real customers</h2></section><section><h2>Our ingredients</h2><img id="leaf" src="${PHOTO()}"></section>
    <div><div><h2>Testimonials</h2></div><div><div><img id="face" src="${PHOTO()}"><img id="face-2" src="${PHOTO()}"></div></div></div></main>`);
  if (!page) return;
  await blurPeople(page);
  for (const id of ['#worn', '#by', '#face', '#face-2']) assert.ok(await blurred(page, id), id);
  for (const id of ['#product', '#leaf']) assert.equal(await blurred(page, id), false, id);
  await page.close();
});

/** As `blurred`, for what is inside a widget with a shadow root of its own: the element found through `host`'s root. */
const blurredInside = (page: Page, host: string, selector: string) => page.evaluate(([h, sel]) => {
  for (let e: Element | null = document.querySelector(h)!.shadowRoot!.querySelector(sel); e; e = e.parentElement || (e.getRootNode() as ShadowRoot).host || null) {
    if (/blur\(/.test(getComputedStyle(e).filter)) return true;
  }
  return false;
}, [host, selector] as const);

/** Hydrant's section of customers' videos, 16 Dec 2026: a widget that keeps its videos in a shadow root. */
const CUSTOMERS = `<section class="hbs-hero"><h1>Hydration</h1><img id="product" src="${PHOTO()}"></section>
  <section data-secref="b3" class="hbc-section"><div><p id="eyebrow">On camera, not just in writing</p><h2 id="title">Real Customers, <em id="title-part">Real Results</em></h2></div>
    <div id="widget"></div></section>
  <section><h2>Our science</h2><img id="chart" src="${PHOTO()}"><div id="other"></div></section>`;

test("customers' videos inside a widget's own part of the page (a shadow root) are blurred, also those that come later", async (t) => {
  const page = await open(t, CUSTOMERS);
  if (!page) return;
  await page.evaluate((src) => {
    const inside = document.getElementById('widget')!.attachShadow({ mode: 'open' });
    inside.innerHTML = `<style>video,img{width:220px;height:390px}</style><div class="track"><video id="v1"></video><div><img id="poster" src="${src}"></div><button id="next">Next</button><div id="deeper"></div></div>`;
    inside.getElementById('deeper')!.attachShadow({ mode: 'open' }).innerHTML = `<img id="nested" style="width:220px;height:390px" src="${src}">`;
    // A widget of the same kind in a section that is not about people.
    document.getElementById('other')!.attachShadow({ mode: 'open' }).innerHTML = `<img id="own" style="width:220px;height:390px" src="${src}">`;
  }, PHOTO());
  const count = await blurPeople(page);
  assert.deepEqual(count, { names: 0, photos: 3, frames: 0 });
  for (const id of ['#v1', '#poster']) assert.ok(await blurredInside(page, '#widget', id), id);
  assert.ok(await page.evaluate(() => /blur/.test(getComputedStyle(document.querySelector('#widget')!.shadowRoot!.querySelector('#deeper')!.shadowRoot!.querySelector('#nested')!).filter)), 'a widget in the widget');
  assert.equal(await blurredInside(page, '#widget', '#next'), false);
  assert.equal(await blurredInside(page, '#other', '#own'), false);
  for (const id of ['#eyebrow', '#title', '#title-part', '#product', '#chart']) assert.equal(await blurred(page, id), false, id);
  // The carousel turns: a new video is blurred at once, a new picture with its block's own pass.
  await page.evaluate((src) => { document.querySelector('#widget')!.shadowRoot!.querySelector('.track')!.insertAdjacentHTML('beforeend', `<video id="v2"></video><img id="p2" src="${src}">`); }, PHOTO());
  assert.ok(await blurredInside(page, '#widget', '#v2'));
  assert.equal(await blurredInside(page, '#widget', '#p2'), false, 'not yet marked');
  await blurPeopleIn(page, 'b3');
  assert.ok(await blurredInside(page, '#widget', '#p2'));
  await page.close();
});

test("a widget that loads only once its block is on screen is blurred by the block's own pass", async (t) => {
  const page = await open(t, CUSTOMERS);
  if (!page) return;
  assert.deepEqual(await blurPeople(page), { names: 0, photos: 0, frames: 0 });
  await page.evaluate((src) => { document.getElementById('widget')!.attachShadow({ mode: 'open' }).innerHTML = `<img id="face" style="width:220px;height:390px" src="${src}">`; }, PHOTO());
  await blurPeopleIn(page, 'b3');
  assert.ok(await blurredInside(page, '#widget', '#face'));
  await page.close();
});

test('a widget that is locked (a closed shadow root) is blurred whole in a section about people, and nowhere else', async (t) => {
  const page = await open(t, CUSTOMERS);
  if (!page) return;
  await page.evaluate((src) => {
    for (const id of ['widget', 'other']) document.getElementById(id)!.attachShadow({ mode: 'closed' }).innerHTML = `<img style="width:220px;height:390px" src="${src}"><b>Priya Patel</b>`;
  }, PHOTO());
  assert.deepEqual(await blurPeople(page), { names: 0, photos: 0, frames: 0 }, 'not counted: it may as well be empty');
  assert.ok(await blurred(page, '#widget'));
  for (const id of ['#other', '#eyebrow', '#title', '#product', '#chart']) assert.equal(await blurred(page, id), false, id);
  await page.close();
});

test("a widget's reviews are found by their names inside its shadow root", async (t) => {
  const page = await open(t, `<section data-secref="w"><h2>Glow serum</h2><div id="app"></div></section>`);
  if (!page) return;
  await page.evaluate((src) => {
    document.getElementById('app')!.attachShadow({ mode: 'open' }).innerHTML = `<img id="logo" src="${src}"><div class="reviews-list"><img id="face" src="${src}"><b id="who">Priya Patel</b><p id="body">Lovely texture, my skin feels great.</p><i class="jdgm-rev__author" id="app-name">Sam</i></div>`;
  }, PHOTO());
  await blurPeople(page);
  for (const id of ['#face', '#who', '#app-name']) assert.ok(await blurredInside(page, '#app', id), id);
  for (const id of ['#logo', '#body']) assert.equal(await blurredInside(page, '#app', id), false, id);
  await page.close();
});

test('names in capitals, and with something after them, are names; labels in capitals and the words of a title are not', async (t) => {
  const names = ['JORDAN P.', 'Jordan P. ✓ Verified Buyer', 'JORDAN P. — VERIFIED BUYER', 'SAM T., RD', 'Priya Patel, 34', 'MARK THOMPSON ✓ Verified', "SEAN O'NEIL B.", '— Anna B.', '@jane.doe ✓'];
  const labels = ['LOW SUGAR', 'ZERO CRASH', 'VITAMIN C', 'Vitamin C.', 'Flavor', 'VERIFIED BUYER', 'Vegan, 20 sticks', 'REAL FRUIT', 'SHOP NOW', 'Real Results', 'Trust Them'];
  const page = await open(t, `<section data-secref="r" class="reviews"><h2 id="h">Loved by <em id="part">Busy Parents</em></h2>
    ${names.map((n, i) => `<div class="card"><p>Good stuff, would buy it again.</p><p id="n${i}">${n}</p></div>`).join('')}
    ${labels.map((n, i) => `<div class="card"><p>Good stuff, would buy it again.</p><p id="l${i}">${n}</p></div>`).join('')}
    <div class="card"><p id="quote">“My whole family drinks it now.”</p><div>★★★★★</div><p id="after">DEVON KING</p></div>
    <div class="card"><a href="/r/1"><span id="in-link">Tom H.</span><span id="link-label">Read Story</span></a></div>
    <div class="card"><div id="own-words">DEVON K.<div>Austin</div></div></div></section>`);
  if (!page) return;
  await blurPeople(page);
  for (const [i, n] of names.entries()) assert.ok(await blurred(page, `#n${i}`), n);
  for (const [i, n] of labels.entries()) assert.equal(await blurred(page, `#l${i}`), false, n);
  for (const id of ['#after', '#in-link', '#own-words']) assert.ok(await blurred(page, id), id);
  for (const id of ['#h', '#part', '#quote', '#link-label']) assert.equal(await blurred(page, id), false, id);
  await page.close();
});

test('a line full of check marks does not hold the capture up', async (t) => {
  const page = await open(t, `<section data-secref="r" class="reviews"><h2>Reviews</h2>
    <p id="marks">Jane${' ✅'.repeat(27)} x</p><p id="name">Anna B.${' ✅'.repeat(24)}</p></section>`);
  if (!page) return;
  const from = Date.now();
  await blurPeople(page);
  // One pattern for all the badges took more than 15 seconds here.
  assert.ok(Date.now() - from < 5000, `${Date.now() - from} ms`);
  assert.ok(await blurred(page, '#name'));
  await page.close();
});

test("one buyer's review beside the product: the name is blurred, the product and its plans are not", async (t) => {
  const page = await open(t, `<main><section data-secref="hero" class="hbs-hero"><div class="left"><img id="product" src="${PHOTO()}"><div class="box"><p id="said">“Real sugar, real fruit, my whole family drinks it now.”</p>
      <p id="by">JORDAN P. <span>✓ Verified Buyer</span></p></div></div>
      <div><h1>Hydration for people sick of electrolytes</h1><b id="plan">Subscribe</b><span id="brand">Hydrant Original</span></div></section>
    <section><h2>Why I started</h2><img id="founder" src="${PHOTO()}"><p id="founder-name">John Sherwin</p></section></main>`);
  if (!page) return;
  assert.deepEqual(await blurPeople(page), { names: 1, photos: 0, frames: 0 });
  assert.ok(await blurred(page, '#by'));
  for (const id of ['#product', '#said', '#plan', '#brand', '#founder', '#founder-name']) assert.equal(await blurred(page, id), false, id);
  await page.close();
});

/** A picture that is no drawing: one pixel of its own colour, shown at whatever size the page gives it. */
const DOT = (n: number) => { const b = Buffer.alloc(58); b.write('BM'); b.writeUInt32LE(58, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14); b.writeInt32LE(1, 18); b.writeInt32LE(1, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.writeUInt32LE(4, 34); b[54] = 40 + n; b[55] = 90; b[56] = 200 - n; return `data:image/bmp;base64,${b.toString('base64')}`; };

test("small customer photos are blurred too (a phone shows the strip above the reviews at 31px); stars and icons are not", async (t) => {
  const at31 = 'style="width:31px;height:31px"';
  const page = await open(t, `<main><section data-secref="top" class="benefits"><img id="benefit" ${at31} src="${DOT(1)}"></section>
    <section data-secref="r" class="oke-reviews-widget"><h2>Reviews</h2>
      <div class="strip" style="display:flex">${[2, 3, 4].map((n) => `<button><img id="p${n}" ${at31} src="${DOT(n)}"></button>`).join('')}
        <div id="behind" style="width:31px;height:31px;background-image:url('${DOT(5)}')"></div><video id="clip" ${at31}></video>
        <img id="jpg" class="media-icon" ${at31} src="https://cdn.test/reviews/star.jpg"><img id="user" class="user-icon" ${at31} src="${DOT(6)}">
        <img id="feed" class="instagram-item" ${at31} src="https://cdn.test/instagram_17893.webp"></div>
      <div class="loop" style="display:flex">${[7, 8, 7, 8].map((n, i) => `<img id="loop${i}" ${at31} src="${DOT(n)}">`).join('')}</div>
      <div id="stars" style="display:flex">${[0, 1, 2, 3, 4].map((i) => `<img id="s${i}" style="width:24px;height:24px" src="${DOT(9)}">`).join('')}</div>
      <span class="star-row" style="display:inline-block;height:24px"><img id="one-star" style="width:24px;height:24px" src="${DOT(10)}"></span>
      <img id="tiny" style="width:16px;height:16px" src="${DOT(11)}"><img id="wide" style="width:100px;height:22px" src="${DOT(12)}">
      <img id="svg" ${at31} src="${PHOTO(31, 31)}"><img id="g" ${at31} src="https://cdn.test/google_60x.png"><img id="badge" class="verified-badge" ${at31} src="${DOT(13)}">
    </section></main>`);
  if (!page) return;
  await blurPeople(page);
  for (const id of ['#p2', '#p3', '#p4', '#behind', '#clip', '#jpg', '#user', '#feed', '#loop0', '#loop1', '#loop2', '#loop3']) assert.ok(await blurred(page, id), id);
  for (const id of ['#s0', '#s2', '#s4', '#one-star', '#tiny', '#wide', '#svg', '#g', '#badge', '#benefit']) assert.equal(await blurred(page, id), false, id);
  await page.close();
});

test('the words under a figure are its label, not a name; a name under a score still is one', async (t) => {
  const page = await open(t, `<section data-secref="r" class="reviews"><h2>Trust <em>Them</em></h2>
    <div><b>6,000+</b><span id="l1">5-Star Reviews</span></div><div><b>17M+</b><span id="l2">Sticks Sold</span></div><div><b>4.8</b><span id="l3">Average Rating</span></div>
    <div><span id="l4">Happy Drinkers</span><b>252,120+</b></div><div><b>94%</b><p id="l5">Less Cramps</p></div><div><b>1.2 million</b><p id="l6">Bags Shipped</p></div>
    <div><b>5.0</b><p id="n1">Anna Lopez</p></div><div><b>100%</b><p id="n2">Tom H.</p></div></section>`);
  if (!page) return;
  await blurPeople(page);
  for (const id of ['#l1', '#l2', '#l3', '#l4', '#l5', '#l6']) assert.equal(await blurred(page, id), false, id);
  for (const id of ['#n1', '#n2']) assert.ok(await blurred(page, id), id);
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
