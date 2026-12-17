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
// Both go inside widgets that keep their content in a part of the page of its own (a shadow root), where neither a
// search of the page nor its style sheets reach. One that is locked (a closed root) shows nothing of itself to us but
// an empty box that takes up room: in a section about people it is blurred whole.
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
  // A carousel puts new videos in as it turns, also while a clip of it is recorded: every one in a section about people.
  `[data-blimp-people] video{filter:${PHOTO_BLUR}!important}`,
  `:host([data-blimp-people]) video,:host-context([data-blimp-people]) video{filter:${PHOTO_BLUR}!important}`,
].join('\n');

/** Hosts of review widgets drawn in a frame of their own (Loox, Trustpilot, Reviews.io...): the style sheet and markPeople go inside. */
export const REVIEW_FRAME_HOSTS = /(^|\.)(loox\.io|trustpilot\.com|reviews\.io|reviews\.co\.uk|judge\.me|yotpo\.com|okendo\.io|stamped\.io|junip\.co|feefo\.com|bazaarvoice\.com|powerreviews\.com)$/;

export type BlurCount = { names: number; photos: number; frames: number };

/**
 * In the page (page.evaluate): mark the people inside review, testimonial and customer gallery sections, under
 * `root` (a block's data-secref, or the whole document). `all`: the whole document is one such section (inside a
 * review widget's own frame). `css`: the style sheet, put in every shadow root under `root`. Returns what it marked
 * this time. Self-contained: nothing from outside is used.
 */
export function markPeople(arg: { ref: string | null; all: boolean; css: string }): { names: number; photos: number; frames: number } {
  const out = { names: 0, photos: 0, frames: 0 };
  const root: Element | null = arg.ref ? document.querySelector(`[data-secref="${arg.ref}"]`) : document.body;
  if (!root) return out;
  // Shadow roots: what is under an element, inside those too; the element above another, out of one; whether one holds
  // another. A root that is closed cannot be entered (hollow, below).
  const under = (from: Element, pick = '*'): Element[] => {
    const list: Element[] = [];
    const walk = (node: ParentNode) => {
      for (const el of Array.from(node.querySelectorAll('*'))) {
        if (pick === '*' || el.matches(pick)) list.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    if (from.shadowRoot) walk(from.shadowRoot);
    walk(from);
    return list;
  };
  const hostOf = (el: Element): Element | null => (el.getRootNode() as ShadowRoot).host || null;
  const over = (el: Element): Element | null => el.parentElement || hostOf(el);
  const holds = (a: Element, b: Element): boolean => {
    for (let x: Element | null = b; x; x = hostOf(x)) if (a.contains(x)) return true;
    return false;
  };
  const said = (el: Element) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  const everything = under(root);
  const trees: (Element | ShadowRoot)[] = [root];
  for (const el of [root, ...everything]) if (el.shadowRoot) trees.push(el.shadowRoot);
  // The style sheet goes in each root, at every pass: a widget that sets its own sheets anew drops ours.
  if (trees.length > 1) {
    try {
      const w = window as unknown as { __secPeople?: CSSStyleSheet };
      const sheet = (w.__secPeople = w.__secPeople || new CSSStyleSheet());
      if (!sheet.cssRules.length) sheet.replaceSync(arg.css);
      for (const t of trees) if (t instanceof ShadowRoot && !t.adoptedStyleSheets.includes(sheet)) t.adoptedStyleSheets = [...t.adoptedStyleSheets, sheet];
    } catch {
      // A browser without such style sheets: the widget's inside stays as it is.
    }
  }
  // An element that takes up room and holds nothing we can see: a widget in a closed root, or an empty box, on which a
  // blur shows nothing. Not one that draws something itself (an icon as ::before).
  const hollow = (el: Element, min: number): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width < min || r.height < min || el.shadowRoot || !/^(article|aside|blockquote|div|footer|header|main|nav|p|section|span)$|-/i.test(el.tagName)) return false;
    if (Array.from(el.children).some((c) => { const b = c.getBoundingClientRect(); return b.width >= 2 && b.height >= 2; })) return false;
    if (el.querySelector('img,picture,video,canvas,svg,iframe') || ((el as HTMLElement).innerText || '').trim()) return false;
    return ['::before', '::after'].every((p) => /^(none|normal)$/.test(getComputedStyle(el, p).content));
  };
  // Sections about people, by the names themes and apps give them. "preview" is not a review.
  const SECTION = /review|testimonial|ugc|instagram|insta-?feed|instafeed|social-?feed|tiktok|as-?worn|shop-?the-?look|customer-?(photo|gallery|stor)|jdgm|yotpo|okendo|loox|stamped|junip|trustpilot|bazaarvoice|\bbv-|pixlee|foursixty|fs-timeline|covet-pics|tagembed|taggbox|curator|juicer|elfsight|eapps-instagram|moast/;
  // Inside one: what holds a person's name or face.
  const NAMEISH = /author|reviewer|byline|user-?name|nickname|customer-?name|client-?name|person|profile-?name|(^|[-_ ])name([-_ ]|$)|handle|initials|user-?letter|signature|cite/;
  const AVATARISH = /avatar|profile|user-?(img|image|photo|pic)|headshot|portrait|face/;
  const words = (el: Element) => `${typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '')} ${el.id || ''} ${el.getAttribute('itemprop') || ''} ${el.getAttribute('data-testid') || ''}`.toLowerCase().replace(/preview/g, ' ');
  const mark = (el: Element, kind: 'name' | 'photo' | 'frame', counts = true) => {
    for (let x: Element | null = el; x; x = hostOf(x)) if (x.closest('[data-blimp-blur]')) return;
    el.setAttribute('data-blimp-blur', kind);
    if (counts) out[kind === 'name' ? 'names' : kind === 'photo' ? 'photos' : 'frames'] += 1;
  };
  // The file a picture shows: an <img>'s, or what is painted behind an element.
  const fileOf = (el: Element): string => el.tagName === 'IMG' ? (el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src : (getComputedStyle(el).backgroundImage.match(/^url\("?(.*?)"?\)/) || [])[1] || '';
  // Whether a small picture is an icon and not a photo: drawn (svg), named as one, or the same picture side by side, as
  // stars are. Not "the same picture again": a carousel that goes round repeats its customers' photos too. In doubt it
  // is a photo.
  const ICON = /icon(?![ei])|logo|badge|star(?![tb])|(^|[^a-z])rating|arrow|chevron|caret|sprite/;
  const ICON_FILE = /^(facebook|fb|instagram|ig|tiktok|youtube|twitter|x|pinterest|google|g|trustpilot|amazon|visa|paypal|shop-?pay|play|close|quotes?|check(mark)?|tick|verified|flag|thumbs?[-_]?(up|down))([-_](white|black|dark|light|small|\d{0,4}x\d{0,4}))?\.\w{3,4}$/;
  const icon = (el: Element, w: string): boolean => {
    const file = fileOf(el);
    if (!file || /^data:image\/svg|\.svg([?#]|$)/i.test(file)) return true;
    if (/\.jpe?g([?#]|$)/i.test(file) || /user|customer|reviewer|author|client|person/.test(w)) return false;
    const name = /^(data|blob):/.test(file) ? '' : (file.split(/[?#]/)[0].split('/').pop() || '').toLowerCase();
    if (ICON.test(w) || ICON.test(name) || ICON_FILE.test(name)) return true;
    const row = el.parentElement;
    if (row && /(^|[^a-z])(stars?|rating)([^a-z]|$)/.test(words(row)) && row.getBoundingClientRect().height <= 44) return true;
    return [el.previousElementSibling, el.nextElementSibling].some((x) => x?.tagName === el.tagName && fileOf(x) === file);
  };
  // A heading that says its section is about people.
  const ABOUT = /\b(reviews?|testimonials?|what (our )?customers (say|are saying)|real (people|customers|results)|as worn by|follow us|#\w{3,}|@\w{3,}|instagram|tiktok)\b/i;
  // What a page is made of: one of these is a whole section.
  const WHOLE = 'section,[id^="shopify-section"],.shopify-section';
  const sections: Element[] = [];
  if (arg.all) sections.push(document.body);
  else {
    const inRoot = [root, ...everything];
    const known = (el: Element) => sections.some((s) => holds(s, el));
    // What an earlier pass of the page found to be one: this block, or a part of it.
    if (root.closest('[data-blimp-people]')) sections.push(root);
    for (const el of inRoot) if (el.hasAttribute('data-blimp-people') && !known(el)) sections.push(el);
    // The block itself, or its section, may say what it is.
    const up = root.closest('[class],[id]');
    if (up && SECTION.test(words(up))) sections.push(up);
    for (const el of inRoot.slice(0, 6000)) {
      if (SECTION.test(words(el)) && !known(el)) sections.push(el);
    }
    // A section whose heading leaves no doubt: "Reviews", "What our customers say", "Follow us on Instagram".
    for (const h of everything) {
      if (!/^H[1-4]$/.test(h.tagName) || !ABOUT.test(h.textContent || '')) continue;
      let s: Element | null = over(h);
      // The heading's section: the nearest ancestor that also holds pictures or several items. Never past the section
      // the heading is in, nor up to what holds the page's other sections or its title: "Real Customers, Real Results"
      // over videos that had not loaded took a whole landing page for one (Hydrant, 16 Dec 2026), and blurred its
      // product's photo and the names of its plans.
      let stopped = false;
      for (let i = 0; s && i < 4 && under(s, 'img,picture,video,[class*="item"],[class*="card"],li').length < 2; i++) {
        const inside: Element = s;
        const up: Element | null = over(inside);
        if (inside.matches(WHOLE) || (up && Array.from(up.querySelectorAll(`h1,${WHOLE}`)).some((x) => !holds(inside, x)))) {
          stopped = true;
          break;
        }
        s = up;
      }
      if (!s || s === document.body) continue;
      if (!known(s)) sections.push(s);
      // A heading in a section to itself: its pictures may be in the next one, when that has no heading as high.
      const next = stopped ? s.nextElementSibling : null;
      const rank = Number(h.tagName.slice(1));
      if (next && !known(next) && !under(next, 'h1,h2,h3,h4').some((x) => Number(x.tagName.slice(1)) <= rank)
        && (under(next, 'img,picture,video,iframe').length || [next, ...under(next)].some((x) => hollow(x, 200)))) sections.push(next);
    }
    // One review on its own, anywhere on the page ("JORDAN P. ✓ Verified Buyer" under the product's photo): the
    // smallest box around a buyer's badge that also holds what they said.
    for (const t of trees) {
      const texts = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const badge = (texts.currentNode.textContent || '').replace(/\s+/g, ' ').trim();
        if (badge.length > 60 || !/\bverified (buyer|purchaser?|reviewer|customer|shopper)\b/i.test(badge)) continue;
        let card: Element | null = texts.currentNode.parentElement;
        if (!card || card.closest('script,style,noscript,template,select,option,label,nav')) continue;
        for (let i = 0; card && i < 5 && said(card).length < badge.length + 25; i++) card = over(card);
        if (card && !card.matches('body,main') && !card.querySelector('h1') && said(card).length <= 1500 && !known(card)) sections.push(card);
      }
    }
  }
  // Remembered, for what loads in them later and for the passes of single blocks.
  for (const s of sections) if (arg.all || !s.matches('html,body')) s.setAttribute('data-blimp-people', '');
  // A line of a reviewer's profile, by its label: "Age Range: 25 - 34", "Gender: Female", "Wellness Concern: Sleep".
  const PROFILE = /^(age( range| group)?|gender|sex|location|lives in|from|skin (type|tone|concerns?)|hair (type|texture|colou?r)|eye colou?r|height|weight|body (type|shape)|bra size|size (usually )?(worn|bought|purchased|ordered)|usually wears|(wellness|health|skin|hair) (concerns?|goals?)|concerns?|goals?|pregnan\w*|nursing|diet(ary)?( needs)?|ethnicity|occupation|activity level|reviewer type|i am an?)\s*:?(\s|$)/i;
  // Filter, sort and search controls carry the same labels ("Age Range" as a filter), and are not anyone's profile.
  const CONTROLS = 'a[href],button,label,select,option,input,textarea,[role="button"],[role="tab"],[role="listbox"],[role="combobox"],nav,[class*="filter" i],[class*="sort" i],[class*="facet" i],[class*="search" i]';
  // "Jane", "Jane D.", "Mark Thompson", and the words a review section also writes that way.
  const NAME = /^[A-Z][a-zà-ÿ'’-]{1,20}( [A-Z][a-zà-ÿ'’-]{1,20})?( [A-Z]\.?)?$/;
  const NOT_NAME = /^(Verified|Reviews?|Read|More|Show|Load|Next|Previous|Helpful|Report|Share|Yes|No|Sort|Filter|Recommended|Write|Ask|Submit|Customer|Customers|Rating|Ratings|Photos?|Videos?|All|Newest|Oldest|Highest|Lowest|Most|Shop|Buy|Add|View|Free|New|Sale|Size|Fit|Quality|Value|Comfort|Color|Colour|Overall|Excellent|Great|Good|Amazing|Perfect|Love|Loved|Awesome|Beautiful|Nice|Okay|Poor|Bad|Terrible|Small|Large|Medium|True|Runs|Questions?|Answers?|Instagram|Tiktok|Facebook|Twitter|Pinterest|Youtube|Follow|Featured|Trending|Popular|Bestseller|Bestsellers|Collection|Home|Women|Men|Kids|Gifts?|Too|Just|Not|Very|Slightly|Somewhat|A Bit|Taste|Smell|Scent|Texture|Price|Durability|Effectiveness|Ease|Quantity|Results|Fast|Slow|Easy|Hard|Soft|Firm|Tight|Loose|Long|Short|Light|Dark|Dry|Oily|Normal|Combination|Sensitive|Age|Skin|Hair|Type|Height|Weight|Usually|Bought|Purchased|Pros|Cons|Real|Trust|Trusted|Our|The|What|Why|How|Flavou?r|Vitamin)\b/;
  // A buyer's badge at the end of a name: "Verified Buyer", "✓".
  const BADGE = /(verified( (buyer|purchaser?|reviewer|customer|shopper))?|✓|✔|✅)$/i;
  // What a count or a score is labelled with: "Average Rating", "Sticks Sold". Not a surname in any of them.
  const LABEL = / (Rating|Reviews?|Stars?|Score|Sold|Shipped|Delivered|Served|Orders?|Customers?|Buyers?|Members|Subscribers|Products?|Countries|Guarantee|Satisfaction|Shipping|Returns?)$/;
  // The words under or over a big round figure ("17M+", "94%", "12,000+"). Not under a plain "5.0": that is a score, and
  // the next line may well be who gave it.
  const FIGURE = /^[$€£]?\d[\d.,]*\s?(%|\+|[kmb]\+?|(million|thousand|billion)\+?)$/i;
  const figured = (el: Element): boolean => [el.previousElementSibling, el.nextElementSibling].some((x) => !!x && FIGURE.test(said(x)));
  // How sure it is that a line is who wrote the review. 2: "Jane D.", "JANE D.", "Jane D., RD", "Mark Thompson, 34",
  // a name with a buyer's badge. 1: it reads as a name. 0: it does not. Capitals alone are also how labels are
  // written ("LOW SUGAR"): they are a name only right after the words between quotation marks.
  const person = (line: string, el: Element, s: Element): 0 | 1 | 2 => {
    const start = line.replace(/^[—–-]\s*/, '');
    // Off the end one badge at a time: one pattern for all of them takes a minute on a line full of check marks.
    let bare = start.trim();
    while (BADGE.test(bare)) bare = bare.replace(BADGE, '').replace(/[\s—–|·•,-]+$/, '');
    const loud = !/[a-zà-ÿ]/.test(bare);
    const full = loud ? bare.replace(/[A-ZÀ-Þ][A-ZÀ-Þ'’-]+/g, (x) => x[0] + x.slice(1).toLowerCase()) : bare;
    const [who, ...rest] = full.split(/\s*,\s*|\s+[—–|·•-]\s+/);
    if (!NAME.test(who) || NOT_NAME.test(who)) return 0;
    if (/ [A-Z]\.$/.test(who) || !rest.length && /verified/i.test(start.slice(bare.length)) || / /.test(who) && /^((aged? )?\d{2}|rdn?|md|phd|dds|rn|np)$/i.test(rest.join(' '))) return 2;
    if (rest.length) return 0;
    if (LABEL.test(who) || figured(el)) return 0;
    if (!loud) return 1;
    for (let x: Element | null = el, i = 0; x && x !== s && i < 3; x = over(x), i++) {
      for (let p = x.previousElementSibling; p; p = p.previousElementSibling) if (/[a-z]/i.test(said(p))) return /[”"»]$/.test(said(p)) ? 1 : 0;
    }
    return 0;
  };
  for (const s of sections) {
    // The section itself can be such a widget.
    if (hollow(s, 40)) mark(s, 'frame', false);
    for (const el of under(s).slice(0, 8000)) {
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
        // A picture of 40px and more may be a face, and so may a smaller one that is no icon: a strip of customers'
        // photos is 31px high on a phone, with clear faces (Hydrant, 16 Dec 2026). Stars, badges and icons are kept.
        if (r.width >= 40 && r.height >= 40) mark(el, 'photo');
        else if (AVATARISH.test(w) && r.width >= 20) mark(el, 'photo');
        else if (Math.min(r.width, r.height) >= 20 && Math.max(r.width, r.height) <= 2.2 * Math.min(r.width, r.height) && !icon(el, w)) mark(el, 'photo');
        continue;
      }
      if (AVATARISH.test(w) && r.width <= 160 && r.height <= 160) { mark(el, 'photo'); continue; }
      // Not counted: most are just empty.
      if (hollow(el, 40)) { mark(el, 'frame', false); continue; }
      const text = said(el);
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
      // A leaf of text that reads as a name or a handle: "Jane D.", "Mark Thompson", "@jane.doe", "— Sam K". Of what is
      // no leaf only its own words count, and only when there is no doubt.
      const leaf = Array.from(el.children).every((c) => /^(b|strong|span|em|i|small)$/i.test(c.tagName));
      const line = leaf ? text : Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
      const sure = line ? person(line, el, s) : 0;
      if (sure === 2 && !el.closest('nav')) { mark(el, 'name'); continue; }
      // Controls carry labels, not people ("Sign Up", "Load More", a tab): only a class name, or no doubt, makes one a name.
      if (!leaf || el.closest('a[href],button,label,select,option,input,textarea,[role="button"],[role="tab"],nav')) continue;
      if (/(^|\s)@[a-z0-9_.]{3,}(\s*(verified.*|✓|✔|✅))?$/i.test(text)) { mark(el, 'name'); continue; }
      // The words of a title are not people: "Real Customers, <em>Real Results</em>", "Loved by <em>Busy Parents</em>".
      const title = el.closest('h1,h2,h3,h4,h5,h6');
      if (title && (ABOUT.test(said(title)) || title !== el && /^H[12]$/.test(title.tagName) && said(title).length > text.length + 2)) continue;
      if (sure) mark(el, 'name');
    }
  }
  return out;
}

/** What it takes to apply the style sheet once per page and frame. */
async function styleFrame(frame: Frame, all: boolean): Promise<BlurCount> {
  await frame.addStyleTag({ content: PEOPLE_BLUR_CSS }).catch(() => {});
  return frame.evaluate(markPeople, { ref: null, all, css: PEOPLE_BLUR_CSS }).catch(() => ({ names: 0, photos: 0, frames: 0 }));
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
  let count = await page.evaluate(markPeople, { ref, all: false, css: PEOPLE_BLUR_CSS }).catch(() => ({ names: 0, photos: 0, frames: 0 }));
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
