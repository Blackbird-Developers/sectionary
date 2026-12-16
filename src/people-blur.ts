// Blurring the people on a store page before it is pictured (docs/SHOPPER-DATA.md, PD-06/PD-07, option B).
//
// Store pages show people who are not the store and not our users: reviewers' names and photos, customers in
// "as worn by" galleries, embedded social posts. Designers study how such a section is built, so before any
// screenshot, clip, moment or A/B version picture is taken, the crawler blurs in its own browser:
//   names    reviewer and customer names, avatars' initials, social handles, and the reviewer's profile beside a
//            review: verified badge, age range, gender, location, skin type, wellness concern (a light blur)
//   photos   faces and photos inside review, testimonial and customer gallery sections, and avatars (a heavy blur)
//   frames   embedded social posts (Instagram, TikTok, X, Facebook) and review widgets drawn in a frame
// The review text itself stays readable: with its name blurred it no longer points at a person, and it is what
// shows the section's layout. Founder and team sections are left as they are (owner's question 2).
//
// Two layers, because review widgets load late (often only when scrolled to):
//   PEOPLE_BLUR_CSS   a style sheet with the review and gallery apps' own class names: it applies to whatever
//                     arrives later, in every frame it is put in
//   markPeople        runs in the page: finds review, testimonial and gallery sections by their names, and inside
//                     them names, handles, avatars and photos by their class names and their shape. It marks them
//                     with data-blimp-blur, which the style sheet blurs. Run before the full-page picture and again
//                     on each block just before its own picture.
// No detector is perfect: a missed name is why removal on request stays in place, and a blurred product photo in a
// review card is the price of not missing faces. Nothing is pressed, typed or requested: only how our copy of the
// page looks changes. On by default; --no-blur-people turns it off (recorded in the manifest's capture options).

import type { Frame, Page } from 'playwright';

const NAME_BLUR = 'blur(6px)';
const PHOTO_BLUR = 'blur(18px)';

/** The review, UGC and social apps' own elements for names, avatars and customer media (2026 markup). */
const NAME_SELECTORS = [
  // Judge.me
  '.jdgm-rev__author', '.jdgm-rev__author-wrapper', '.jdgm-rev__icon', '.jdgm-rev__location', '.jdgm-carousel-item__reviewer-name', '.jdgm-rev-widg__reviewer-name',
  // Yotpo (classic and v3)
  '.yotpo-user-name', '.yotpo-reviewer-name', '.yotpo-user-letter', '.yotpo-user-related-fields', '.yotpo-reviewer-initials', '.yotpo-user-field-answer',
  // Okendo
  '.oke-w-reviewer-name', '.oke-reviewer-name', '.oke-w-reviewer-avatar', '.oke-avatar', '.oke-w-reviewer-attributes', '.okeReviews-review-reviewer-profile-details-name',
  // Loox, Stamped, Shopify Product Reviews, Junip, Reviews.io, Trustpilot, Bazaarvoice, PowerReviews, Fera, Ali Reviews, Kudobuzz, Opinew
  '.loox-review-author', '.loox-author', '.stamped-review-header .author', '.stamped-review-avatar', '.stamped-review-header-byline',
  '.spr-review-header-byline', '.junip-review-author', '.junip-reviewer-name', '.R-ReviewsList__item .cssVar-authorName', '.R-ReviewsList__item .R-TextHeading--xxs',
  '[data-consumer-name-typography]', '.bv-author', '.bv-content-author-name', '.pr-rd-author-nickname', '.pr-rd-author-location',
  '.fera-reviewer-name', '.alireviews-author', '.kudobuzz_review_user', '.opinew-reviewer-name',
  // A reviewer's whole profile, not only the name: the column or panel beside each review with the name, the
  // verified badge and the answers a review app asks for (age range, gender, location, skin type, wellness concern...).
  '.oke-w-review-side', '.oke-w-review-reviewer', '.oke-w-review-selectAttributes', '.oke-w-reviewer',
  '.jdgm-rev__cf-ans', '.jdgm-rev__location', '.yotpo-user-field', '.yotpo-user-fields', '.stamped-review-options', '.stamped-review-header-byline',
  '.pr-rd-reviewer-details', '.pr-rd-author-location', '.bv-content-author', '.bv-content-author-userinfo', '.bv-content-data-reference', '.bv-author-userinfo',
  // Generic markup review apps and themes share
  '[itemprop="author"]', '[itemprop="reviewer"]', '.review-author', '.review__author', '.reviewer-name', '.review-name', '.testimonial-author', '.testimonial__author',
  '.testimonial-name', '.testimonial__name', '.customer-name',
];

const PHOTO_SELECTORS = [
  '.jdgm-rev__pics', '.jdgm-rev__vids', '.jdgm-rev__pic-link', '.jdgm-carousel-item__product-image--custom', '.jdgm-gallery',
  '.yotpo-review-images', '.yotpo-media-container', '.yotpo-image-container', '.yotpo-pictures-widget', '.yotpo-reviewer-avatar',
  '.oke-w-review-media', '.oke-reviewContent-media', '.oke-media-grid',
  '.loox-review-img', '.loox-photo', '.stamped-review-image', '.stamped-photos', '.stamped-review-avatar img',
  '.junip-review-media', '.bv-media-item', '.pr-media-carousel', '.fera-review-media',
  // UGC and social galleries: every picture in them is a customer's
  '.fs-timeline img', '.fs-entry-container', '[class*="instafeed"] img', '[id*="instafeed"] img', '[class*="instagram-feed"] img', '[class*="insta-feed"] img',
  '.covet-pics-gallery-item', '.pixlee_container img', '.tagembed-container img', '.taggbox img', '.crt-post img', '.juicer-feed img', '.eapps-instagram-feed img',
  '.eapps-instagram-feed-posts-item', '[class*="ugc"] img', '[class*="ugc"] video', '[class*="shop-the-look"] img',
];

/** Frames that are a social post or a review widget: blurred whole from outside, since their insides belong to someone else's site. */
const FRAME_SELECTORS = [
  'iframe[src*="instagram.com"]', 'iframe[src*="tiktok.com"]', 'iframe[src*="twitter.com"]', 'iframe[src*="platform.x.com"]', 'iframe[src*="facebook.com/plugins/post"]',
  'iframe[src*="lightwidget.com"]', 'iframe[src*="snapwidget.com"]', 'blockquote.instagram-media', 'blockquote.tiktok-embed', 'blockquote.twitter-tweet',
];

/** The style sheet: the apps' own elements, and whatever markPeople marked. Put in every frame. */
export const PEOPLE_BLUR_CSS = [
  `${NAME_SELECTORS.join(',')},[data-blimp-blur="name"]{filter:${NAME_BLUR}!important}`,
  `${PHOTO_SELECTORS.join(',')},[data-blimp-blur="photo"]{filter:${PHOTO_BLUR}!important}`,
  `${FRAME_SELECTORS.join(',')},[data-blimp-blur="frame"]{filter:${PHOTO_BLUR}!important}`,
].join('\n');

/** Hosts of review widgets drawn in a frame of their own (Loox, Trustpilot, Reviews.io...): the style sheet and markPeople go inside. */
export const REVIEW_FRAME_HOSTS = /(^|\.)(loox\.io|trustpilot\.com|reviews\.io|reviews\.co\.uk|judge\.me|yotpo\.com|okendo\.io|stamped\.io|junip\.co|feefo\.com|bazaarvoice\.com|powerreviews\.com)$/;

export type BlurCount = { names: number; photos: number; frames: number };

/**
 * In the page (page.evaluate): mark the people inside review, testimonial and customer gallery sections, under
 * `root` (a block's data-secref, or the whole document). `all`: the whole document is one such section (inside a
 * review widget's own frame). Returns what it marked this time. Self-contained: nothing from outside is used.
 */
export function markPeople(arg: { ref: string | null; all: boolean }): { names: number; photos: number; frames: number } {
  const out = { names: 0, photos: 0, frames: 0 };
  const root: Element | null = arg.ref ? document.querySelector(`[data-secref="${arg.ref}"]`) : document.body;
  if (!root) return out;
  // Sections about people, by the names themes and apps give them. "preview" is not a review.
  const SECTION = /review|testimonial|ugc|instagram|insta-?feed|instafeed|social-?feed|tiktok|as-?worn|shop-?the-?look|customer-?(photo|gallery|stor)|jdgm|yotpo|okendo|loox|stamped|junip|trustpilot|bazaarvoice|\bbv-|pixlee|foursixty|fs-timeline|covet-pics|tagembed|taggbox|curator|juicer|elfsight|eapps-instagram/;
  // Inside one: what holds a person's name or face.
  const NAMEISH = /author|reviewer|byline|user-?name|nickname|customer-?name|client-?name|person|profile-?name|(^|[-_ ])name([-_ ]|$)|handle|initials|user-?letter|signature|cite/;
  const AVATARISH = /avatar|profile|user-?(img|image|photo|pic)|headshot|portrait|face/;
  const words = (el: Element) => `${typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '')} ${el.id || ''} ${el.getAttribute('itemprop') || ''} ${el.getAttribute('data-testid') || ''}`.toLowerCase().replace(/preview/g, ' ');
  const mark = (el: Element, kind: 'name' | 'photo' | 'frame') => {
    if (el.hasAttribute('data-blimp-blur') || el.closest('[data-blimp-blur]')) return;
    el.setAttribute('data-blimp-blur', kind);
    out[kind === 'name' ? 'names' : kind === 'photo' ? 'photos' : 'frames'] += 1;
  };
  // What a page is made of: one of these is a whole section.
  const WHOLE = 'section,[id^="shopify-section"],.shopify-section';
  const sections: Element[] = [];
  if (arg.all) sections.push(document.body);
  else {
    const inRoot = [root, ...Array.from(root.querySelectorAll('*'))];
    // The block itself, or its section, may say what it is.
    const up = root.closest('[class],[id]');
    if (up && SECTION.test(words(up))) sections.push(up);
    for (const el of inRoot.slice(0, 6000)) {
      if (SECTION.test(words(el)) && !sections.some((s) => s.contains(el))) sections.push(el);
    }
    // A section whose heading leaves no doubt: "Reviews", "What our customers say", "Follow us on Instagram".
    for (const h of Array.from(root.querySelectorAll('h1,h2,h3,h4'))) {
      if (!/\b(reviews?|testimonials?|what (our )?customers (say|are saying)|real (people|customers|results)|as worn by|follow us|#\w{3,}|@\w{3,}|instagram|tiktok)\b/i.test(h.textContent || '')) continue;
      let s: Element | null = h.parentElement;
      // The heading's section: the nearest ancestor that also holds pictures or several items. Never past the section
      // the heading is in, nor up to what holds the page's other sections or its title: "Real Customers, Real Results"
      // over videos that had not loaded took a whole landing page for one (Hydrant, 16 Dec 2026), and blurred its
      // product's photo and the names of its plans.
      let stopped = false;
      for (let i = 0; s && i < 4 && s.querySelectorAll('img,picture,video,[class*="item"],[class*="card"],li').length < 2; i++) {
        const inside: Element = s;
        const up: Element | null = inside.parentElement;
        if (inside.matches(WHOLE) || (up && Array.from(up.querySelectorAll(`h1,${WHOLE}`)).some((x) => !inside.contains(x)))) {
          stopped = true;
          break;
        }
        s = up;
      }
      if (!s || s === document.body) continue;
      if (!sections.some((x) => x.contains(s!))) sections.push(s);
      // A heading in a section to itself: its pictures may be in the next one, when that has no heading as high.
      const next = stopped ? s.nextElementSibling : null;
      const rank = Number(h.tagName.slice(1));
      if (next && next.querySelector('img,picture,video,iframe') && !Array.from(next.querySelectorAll('h1,h2,h3,h4')).some((x) => Number(x.tagName.slice(1)) <= rank)
        && !sections.some((x) => x.contains(next))) sections.push(next);
    }
  }
  // A line of a reviewer's profile, by its label: "Age Range: 25 - 34", "Gender: Female", "Wellness Concern: Sleep".
  const PROFILE = /^(age( range| group)?|gender|sex|location|lives in|from|skin (type|tone|concerns?)|hair (type|texture|colou?r)|eye colou?r|height|weight|body (type|shape)|bra size|size (usually )?(worn|bought|purchased|ordered)|usually wears|(wellness|health|skin|hair) (concerns?|goals?)|concerns?|goals?|pregnan\w*|nursing|diet(ary)?( needs)?|ethnicity|occupation|activity level|reviewer type|i am an?)\s*:?(\s|$)/i;
  // Filter, sort and search controls carry the same labels ("Age Range" as a filter), and are not anyone's profile.
  const CONTROLS = 'a[href],button,label,select,option,input,textarea,[role="button"],[role="tab"],[role="listbox"],[role="combobox"],nav,[class*="filter" i],[class*="sort" i],[class*="facet" i],[class*="search" i]';
  for (const s of sections) {
    for (const el of Array.from(s.querySelectorAll('*')).slice(0, 8000)) {
      const w = words(el);
      const tag = el.tagName.toLowerCase();
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      // A form control can draw its arrow as a background picture: it is never a face.
      if (tag === 'select' || tag === 'option' || tag === 'input' || tag === 'textarea') continue;
      const media = tag === 'img' || tag === 'picture' || tag === 'video' || tag === 'canvas' || tag === 'svg' && r.width >= 48 && r.height >= 48
        || (tag !== 'body' && getComputedStyle(el).backgroundImage.startsWith('url('));
      if (tag === 'iframe') { mark(el, 'frame'); continue; }
      if (media) {
        // Stars, badges and icons are small: kept. A picture of 40px and more may be a face.
        if (r.width >= 40 && r.height >= 40) mark(el, 'photo');
        else if (AVATARISH.test(w) && r.width >= 20) mark(el, 'photo');
        continue;
      }
      if (AVATARISH.test(w) && r.width <= 160 && r.height <= 160) { mark(el, 'photo'); continue; }
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 60) continue;
      if (text.length <= 48 && PROFILE.test(text) && !el.closest(CONTROLS)) {
        // The label and its answer: the label's own line, or the smallest box around it that holds the answer too.
        let row: Element = el;
        for (let i = 0; i < 3 && row.parentElement && row.parentElement !== s; i++) {
          const t = (row.parentElement.textContent || '').replace(/\s+/g, ' ').trim();
          if (t.length > 160) break;
          row = row.parentElement;
          if (t.length > text.length + 1) break;
        }
        mark(row, 'name');
        continue;
      }
      if (NAMEISH.test(w)) { mark(el, 'name'); continue; }
      // Controls carry labels, not people ("Sign Up", "Load More", a tab): only a class name above makes one a name.
      if (el.closest('a[href],button,label,select,option,input,textarea,[role="button"],[role="tab"],nav')) continue;
      // A leaf of text that reads as a name or a handle: "Jane D.", "Mark Thompson", "@jane.doe", "— Sam K".
      const leaf = el.children.length === 0 || Array.from(el.children).every((c) => /^(b|strong|span|em|i|small)$/i.test(c.tagName));
      if (!leaf) continue;
      const bare = text.replace(/^[—–-]\s*/, '').replace(/\s*(verified( (buyer|purchase|reviewer|customer))?|✓|✔)\s*$/i, '').trim();
      if (/(^|\s)@[a-z0-9_.]{3,}$/i.test(bare)
        || /^[A-Z][a-zà-ÿ'’-]{1,20}( [A-Z][a-zà-ÿ'’-]{1,20})?( [A-Z]\.?)?$/.test(bare) && !/^(Verified|Reviews?|Read|More|Show|Load|Next|Previous|Helpful|Report|Share|Yes|No|Sort|Filter|Recommended|Write|Ask|Submit|Customer|Customers|Rating|Ratings|Photos?|Videos?|All|Newest|Oldest|Highest|Lowest|Most|Shop|Buy|Add|View|Free|New|Sale|Size|Fit|Quality|Value|Comfort|Color|Colour|Overall|Excellent|Great|Good|Amazing|Perfect|Love|Loved|Awesome|Beautiful|Nice|Okay|Poor|Bad|Terrible|Small|Large|Medium|True|Runs|Questions?|Answers?|Instagram|Tiktok|Facebook|Twitter|Pinterest|Youtube|Follow|Featured|Trending|Popular|Bestseller|Bestsellers|Collection|Home|Women|Men|Kids|Gifts?|Too|Just|Not|Very|Slightly|Somewhat|A Bit|Taste|Smell|Scent|Texture|Price|Durability|Effectiveness|Ease|Quantity|Results|Fast|Slow|Easy|Hard|Soft|Firm|Tight|Loose|Long|Short|Light|Dark|Dry|Oily|Normal|Combination|Sensitive|Age|Skin|Hair|Type|Height|Weight|Usually|Bought|Purchased|Pros|Cons)\b/.test(bare)) {
        mark(el, 'name');
      }
    }
  }
  return out;
}

/** What it takes to apply the style sheet once per page and frame. */
async function styleFrame(frame: Frame, all: boolean): Promise<BlurCount> {
  await frame.addStyleTag({ content: PEOPLE_BLUR_CSS }).catch(() => {});
  return frame.evaluate(markPeople, { ref: null, all }).catch(() => ({ names: 0, photos: 0, frames: 0 }));
}

const add = (a: BlurCount, b: BlurCount): BlurCount => ({ names: a.names + b.names, photos: a.photos + b.photos, frames: a.frames + b.frames });

/**
 * Blur the people on the page as it stands, before the first picture: the style sheet in the page and in every
 * review widget's frame, then the marks. Never fails the capture: a step that cannot run leaves the page as it was.
 */
export async function blurPeople(page: Page): Promise<BlurCount> {
  let count = await styleFrame(page.mainFrame(), false);
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    let host = '';
    try { host = new URL(frame.url()).hostname; } catch { continue; }
    if (REVIEW_FRAME_HOSTS.test(host)) count = add(count, await styleFrame(frame, true));
  }
  return count;
}

/** Again for one block, just before its picture: a review widget that loaded once scrolled to is marked now. */
export async function blurPeopleIn(page: Page, ref: string): Promise<BlurCount> {
  let count = await page.evaluate(markPeople, { ref, all: false }).catch(() => ({ names: 0, photos: 0, frames: 0 }));
  // Frames that appeared since: the style sheet goes in, and they are marked whole.
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    let host = '';
    try { host = new URL(frame.url()).hostname; } catch { continue; }
    if (REVIEW_FRAME_HOSTS.test(host)) count = add(count, await styleFrame(frame, true));
  }
  return count;
}

export const blurLine = (c: BlurCount) => `${c.names} name(s), ${c.photos} photo(s), ${c.frames} embedded post(s) blurred`;
