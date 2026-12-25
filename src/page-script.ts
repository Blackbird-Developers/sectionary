// Functions in this file run INSIDE the captured web page (Playwright serialises
// them with page.evaluate). They must be self-contained: no imports, no closures
// over anything outside the function body.

export type BlockInfo = {
  ref: string;
  index: number;
  typeHint: string;
  parentType: string | null;
  tag: string;
  id: string | null;
  classes: string | null;
  top: number;
  height: number;
  width: number;
  text: string;
  textLength: number;
  headline: string | null;
  buttons: number;
  images: number;
  videos: number;
  bg: string;
};

export type CollectResult = {
  strategy: string;
  /** Share of the page's height covered by block-sized pieces, for the way that was chosen (0 to 1). */
  coverage: number;
  /** The same share for every way that was tried: why this one won. */
  scores: Record<string, number>;
  docHeight: number;
  viewportWidth: number;
  blocks: BlockInfo[];
  /** How many of the blocks found were left out because only the first `maxBlocks` are kept (0 when none was). */
  dropped: number;
};

export type SiteInfo = {
  platform: string;
  theme: Record<string, unknown> | null;
  builder: string | null;
  apps: string[];
  currency: string | null;
  locale: string | null;
};

export type PageMeta = {
  title: string;
  description: string | null;
  canonical: string | null;
  ogImage: string | null;
  lang: string | null;
  h1: string | null;
};

/** Find the visual "blocks" (sections) of the page and tag them with data-secref. */
/**
 * `prefer`: a way a retake's recipe asks for (src/recipe.ts, CaptureRecipe.cut). It wins when it finds blocks at
 * all (two or more, covering a third of the page); otherwise the usual choice stands.
 */
// `maxHeight`: cut anything taller than this many pixels into its rows. Left out, a block may be up to about two
// screens tall, which suits pictures. Watch (src/watch-look.ts) asks for one screen: it compares sections by their
// headings, and a page whose middle is under two screens would otherwise be one block holding every section.
export function collectBlocks(opts: { minHeight: number; maxBlocks: number; prefer?: string | null; maxHeight?: number }): CollectResult {
  // The page's layout width, not innerWidth: on a phone, anything sticking out to the right (a marquee) makes
  // the browser zoom out and innerWidth grow to the overflow's width (vegamour.com, 3 Dec 2026: about 2,000px on
  // a 390px phone), so every block failed "at least half the screen wide" and mobile came out with no blocks.
  const vw = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
  const docH = document.documentElement.scrollHeight;

  function isVisible(el: Element): boolean {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    // Headers are often slimmer than any other block worth keeping (mejuri.com: about 60px).
    const slim = /^(header|nav)$/i.test(el.tagName) || el.getAttribute('role') === 'banner';
    return r.width >= vw * 0.5 && r.height >= (slim ? 40 : opts.minHeight);
  }

  // A section key or data-section-type that is only an ID names nothing. The theme editor gives a new
  // section a timestamp key (16359276425da8ce; 1566389874427 in older themes), apps and theme tools give
  // UUIDs (1148845a-a334-49ac-8a50-943995d6922a), and the clean-up in nameFromKey can leave a stub of one
  // (nothing at all, a UUID cut short). Until 10 Nov 2026 these came out as block types: 6% of all blocks.
  function isIdKey(key: string): boolean {
    const k = key.toLowerCase().replace(/^(?:template|sections)--\d+__/, '');
    return (
      k === '' ||
      /^\d+$/.test(k) ||
      /^1\d{9}[0-9a-f]*$/.test(k) ||
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){1,3}(?:-[0-9a-f]+)?$/.test(k) ||
      /^(?=.*\d)[0-9a-f-]{12,}$/.test(k)
    );
  }

  // hero_banner_kCjXcf -> hero-banner. The tag the theme editor adds to a key is random: it has a capital
  // or a digit in it, or no vowel (footer_custom_dpdhwt). A plain word is part of the name: image_banner
  // came out as "image" and featured_collection as "featured" while any 6+ letter tail was cut. "-section"
  // says nothing (header_section, slideshow-section), and an ID after a name goes too (shogun-custom-html-<uuid>).
  function nameFromKey(key: string): string {
    return key
      .replace(/_(?=[A-Za-z0-9]*[A-Z0-9]|[b-df-hj-np-tv-xz]+$)[A-Za-z0-9]{6,}$/, '')
      .replace(/[-_]?\d+$/, '')
      .replace(/_/g, '-')
      .toLowerCase()
      .replace(/-(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){1,3}(?:-[0-9a-f]*)?|1\d{9}[0-9a-f]*)$/, '')
      .replace(/(.)-sections?$/, '$1');
  }

  // For a section whose key is only an ID: its own name in the wrapper's classes, where themes put the
  // schema's "class" (section-featured-blog, shopify-section--video, collage-section). Layout words are not names.
  const notAName = /^(?:group-.*|template-.*|wrapper|padding.*|full-?width|container|inner|outer|content|default|new|spacing.*|spaced|index|home|page|main|custom|(?:custom-)?apps?(?:-wrapper)?|loaded|blocks?|theme-.*|light|dark|wide|narrow|.*bleed|bg-.*|colou?r.*|scheme.*|mobile|desktop|top|bottom|first|last|animate.*|visible|hidden|margin.*|gutter.*|no-.*|with-.*|has-.*|is-.*|vue|module|items?|wrap|global|shopify)$/;
  function nameFromClasses(cls: string): string | null {
    for (const c of cls.split(/\s+/)) {
      const m = /^(?:shopify-)?section-{1,2}([a-z][a-z0-9-]*[a-z0-9])$/.exec(c) || /^([a-z][a-z0-9-]*[a-z0-9])-section$/.exec(c);
      if (m && !notAName.test(m[1]) && !isIdKey(m[1])) return m[1];
    }
    return null;
  }

  // Words that name a block, found inside class names and ids, most specific first ("featured-collection"
  // before "feature"). Dawn's section names are here because so many themes are built on it. Review apps
  // are here for a block that is the app's own element (its star badges carry the same names, see keyInside).
  const keys: [string, string][] = [
    ['announcement', 'announcement'], ['hero', 'hero'], ['banner', 'banner'], ['slideshow', 'slideshow'], ['testimonial', 'testimonial'],
    ['review', 'review'], ['jdgm', 'review'], ['yotpo', 'review'], ['okendo', 'review'], ['loox', 'review'], ['stamped', 'review'],
    ['faq', 'faq'], ['newsletter', 'newsletter'], ['instafeed', 'instagram'], ['instagram', 'instagram'], ['pricing', 'pricing'],
    ['image-with-text', 'image-with-text'], ['rich-text', 'rich-text'], ['multicolumn', 'multicolumn'], ['multi-column', 'multicolumn'],
    ['collapsible-content', 'collapsible-content'], ['collage', 'collage'],
    ['featured-collection', 'featured-collection'], ['featured-product', 'featured-product'], ['feature', 'feature'], ['logo', 'logo'],
    ['video', 'video'], ['collection', 'collection'], ['product', 'product'], ['gallery', 'gallery'], ['cta', 'cta'], ['contact', 'contact'],
    ['team', 'team'], ['blog', 'blog'], ['footer', 'footer'], ['header', 'header'],
  ];
  // "preview" is not a review (product-preview, jdgm-preview-badge: the star badge on a product card).
  const keyIn = (words: string, skip: string[] = []): string | null => {
    const w = words.replace(/preview/g, ' ');
    for (const [k, type] of keys) if (!skip.includes(k) && w.includes(k)) return type;
    return null;
  };
  // Inside a block only the first few levels count, nearest first and in page order: Dawn-style sections
  // say what they are on their first child (<div class="banner ...">, <div class="collection ...">), while
  // deeper down every product card has a star rating. From inside, "header" and "footer" are a section's
  // own title row or a footer's logo, and a review app's name is its star badge, so those never count.
  const notFromInside = ['header', 'footer', 'jdgm', 'yotpo', 'okendo', 'loox', 'stamped'];
  function keyInside(el: Element, skip: string[]): string | null {
    let level = Array.from(el.children).slice(0, 40);
    for (let depth = 1; depth <= 3 && level.length; depth++) {
      for (const c of level) {
        const k = keyIn(((typeof c.className === 'string' ? c.className : '') + ' ' + (c.getAttribute('id') || '')).toLowerCase(), [...notFromInside, ...skip]);
        if (k) return k;
      }
      level = level.flatMap((c) => Array.from(c.children)).slice(0, 40);
    }
    return null;
  }
  // App widgets that are a block's whole point, at any depth (star badges in product cards do not match).
  const widgets: [string, string][] = [
    ['#judgeme_product_reviews, .jdgm-review-widget, .jdgm-all-reviews-widget, .jdgm-carousel-wrapper, .yotpo-main-widget, #shopify-product-reviews, .spr-container, [data-oke-widget], .okeReviews-reviewsWidget, #looxReviews, .loox-reviews-default, #stamped-main-widget, .stamped-main-widget', 'review'],
    ['[class*="instafeed"], [id*="instafeed"], [class*="instagram-feed"], .fs-timeline, iframe[src*="instagram.com"], iframe[src*="lightwidget.com"], iframe[src*="snapwidget.com"]', 'instagram'],
  ];
  // The heading, last and only for words that leave no doubt.
  const headings: [RegExp, string][] = [
    [/\b(faqs?|frequently asked|questions)\b/i, 'faq'],
    [/\b(reviews?|testimonials?|what (our )?customers (say|are saying))\b/i, 'review'],
    [/\b(instagram|tiktok|follow us)\b|(^|\s)@[a-z0-9_.]{3,}/i, 'instagram'],
    // Not "subscribe" or "sign up" alone: on a subscription store those are the plans.
    [/\b(newsletter|mailing list|join our (list|community)|sign up for (our )?(emails?|updates|newsletter))\b/i, 'newsletter'],
    [/\b(blog|journal|articles)\b/i, 'blog'],
    [/\b(as seen (in|on)|featured in|in the press)\b/i, 'logo'],
    [/\b(you may also like|recommended for you|related products|complete the look)\b/i, 'product-recommendations'],
    [/\b(best ?sellers?|new arrivals?|top picks|trending now)\b/i, 'featured-collection'],
    [/\b(shop by (category|collection)|our collections)\b/i, 'collection-list'],
  ];

  // `own`: only what the element says about itself. For something that was split into pieces a marker
  // found somewhere inside it would be wrong for most pieces (grenson.com: the body's first marked
  // descendant is the footer, and the hero came out as "footer-webpages-part").
  function typeHintFor(el: Element, own = false): string {
    const marked = own ? [el] : [el, ...Array.from(el.querySelectorAll('[data-section-type]'))];
    for (const n of marked) {
      const dst = n.getAttribute('data-section-type');
      if (dst && !isIdKey(dst)) return dst.toLowerCase();
    }
    // getAttribute, not el.id: on a <form> holding <input name="id"> (Shopify's
    // product form) el.id is that input, and id.match threw on a product page.
    const id = el.getAttribute('id') || '';
    const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
    // Shopify ids: shopify-section-template--123__hero_banner_kCjXcf | shopify-section-sections--123__header
    const m = id.match(/^shopify-section-(?:template--\d+__|sections--\d+__)?(.+)$/);
    if (m) {
      const name = nameFromKey(m[1]);
      if (!isIdKey(m[1]) && !isIdKey(name)) return name;
      const named = nameFromClasses(cls);
      if (named) return named;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'header') return 'header';
    if (tag === 'footer') return 'footer';
    if (tag === 'nav') return 'navigation';
    // A section group (shopify-section-group-footer-group) only says where a section sits: it comes last.
    const group = /(?:^|\s)shopify-section-group-(\S+)/.exec(cls);
    // An announcement bar is a thin strip. A tall block that says "announcement" is a theme's content row
    // (beatific.co: box__announcement, 435px).
    const skip = el.getBoundingClientRect().height > 200 ? ['announcement'] : [];
    const k = keyIn(cls.replace(/(?:^|\s)shopify-section-group-\S+/g, ' ') + ' ' + id.toLowerCase(), skip);
    if (k) return k;
    if (!own) {
      for (const [sel, type] of widgets) if (el.querySelector(sel)) return type;
      const inside = keyInside(el, skip);
      if (inside) return inside;
      const h = el.querySelector('h1, h2, h3');
      const heading = h ? (h.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
      for (const [re, type] of headings) if (re.test(heading)) return type;
    }
    if (group && group[1].includes('header')) return 'header';
    if (group && group[1].includes('footer')) return 'footer';
    return 'unknown';
  }

  const vh = window.innerHeight;
  const maxH = opts.maxHeight ?? Math.round(Math.max(vh * 2.2, vw < 600 ? 2400 : 1800));

  // How tall an element's content really is. A wrapper can claim one screen
  // while its content runs for eight (store.dji.com: main is 900px, its content
  // 8,201px). Only when the overflow is painted, not inside a scroll box.
  function extent(el: Element): number {
    const h = el.getBoundingClientRect().height;
    return getComputedStyle(el).overflowY === 'visible' ? Math.max(h, (el as HTMLElement).scrollHeight || 0) : h;
  }

  // A child that can be a block of its own: visible, at least half the screen
  // wide (so side-by-side columns never split their parent), on screen, and
  // part of the page's flow. Pinned or absolutely placed elements are overlays,
  // except a header laid over the hero, which is wide, short and at the top.
  function isRow(el: Element): boolean {
    if (!isVisible(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.right <= 0 || r.left >= vw) return false;
    const pos = getComputedStyle(el).position;
    // A sticky layer as tall as the screen is a pinned backdrop (anker.com's video stages): it overlaps
    // whatever scrolls past it, so its picture would only repeat its neighbours.
    if (pos === 'sticky' && r.height >= vh * 0.8) return false;
    if (pos !== 'fixed' && pos !== 'absolute') return true;
    // A pinned element's position is measured against the screen, an absolute one's against the page.
    const top = pos === 'fixed' ? r.top : r.top + window.scrollY;
    return top <= 10 && r.width >= vw * 0.9 && r.height <= vh * 0.4;
  }

  // Anything taller than about two screens is a wrapper (a page builder's
  // canvas, a custom "main" section, the body itself). Descend until the
  // pieces are block-sized. `splits` counts real splits against `budget`;
  // single-child wrapper hops are free but capped so a pathological DOM cannot
  // loop forever.
  // `first`: the walk from the body has not made its first cut yet. Until it has, height is no reason
  // to stop: a short page (amydiener.com, under two screens) would otherwise be one block, the body.
  function refine(el: Element, splits: number, hops: number, budget: number, note: { refined: boolean }, first = false): Element[] {
    const h = extent(el);
    if ((h <= maxH && !first) || splits >= budget || hops >= 14) return [el];
    const kids = Array.from(el.children).filter(isRow);
    if (kids.length < 2) {
      const wrapper = Array.from(el.children).find((c) => isRow(c) && extent(c) >= h * 0.6);
      return wrapper ? refine(wrapper, splits, hops + 1, budget, note, first) : [el];
    }
    const sum = kids.reduce((s, k) => s + extent(k), 0);
    if (sum < h * 0.6) return [el];
    note.refined = true;
    return kids.flatMap((k) => refine(k, splits + 1, hops + 1, budget, note));
  }

  // Nothing to look at: no words, no media, no background picture. Page builders space their rows with
  // empty strips (anker.com: 96px `ipc_spacer` divs) and reserve scroll room with empty full-screen boxes.
  function isEmpty(el: Element): boolean {
    if (((el as HTMLElement).innerText || '').trim()) return false;
    if (el.querySelector('img, picture, video, svg, canvas, iframe, input, select, textarea')) return false;
    for (const node of [el, ...Array.from(el.querySelectorAll('*')).slice(0, 40)]) {
      const bg = getComputedStyle(node).backgroundImage;
      if (bg && bg !== 'none') return false;
    }
    return true;
  }

  const outermost = (list: Element[]) => list.filter((el) => !list.some((o) => o !== el && o.contains(el)));

  // Three ways to cut a page. None is trusted blindly: each is scored by how
  // much of the page it covers with block-sized pieces, because a way that
  // "works" can still miss nearly everything. farrow-ball.com has a header and
  // a footer tag and 16 plain div rows in between (14% covered); jbhifi.com.au
  // marks only its header and footer as Shopify sections (8%).
  const ways: { name: string; budget: number; roots: () => Element[] }[] = [
    { name: 'shopify-sections', budget: 4, roots: () => Array.from(document.querySelectorAll('.shopify-section')) },
    {
      name: 'semantic',
      budget: 4,
      roots: () =>
        outermost(
          Array.from(
            document.querySelectorAll('header, footer, section, [class*="elementor-top-section"], .e-con.e-parent, .section, .w-section, [data-section]'),
          ).filter(isVisible),
        ),
    },
    // The page's own flow from the top: rows of the body, then rows of whatever is still too tall.
    { name: 'flow', budget: 6, roots: () => [document.body] },
  ];

  type Cut = { name: string; chosen: Element[]; parentHint: Map<Element, string>; score: number };
  const cuts: Cut[] = ways.map((way) => {
    const note = { refined: false };
    const parentHint = new Map<Element, string>();
    const roots = way.name === 'flow' ? way.roots() : outermost(way.roots().filter(isVisible));
    const chosen = outermost(
      roots.flatMap((el) => {
        // The body says nothing about its pieces: WordPress puts words like `wp-custom-logo` on it,
        // and every block of papyrusonline.com came out as "logo-part".
        const hint = el === document.body ? 'unknown' : typeHintFor(el, true);
        const parts = refine(el, 0, 0, way.budget, note, el === document.body);
        if (hint !== 'unknown') for (const p of parts) if (p !== el) parentHint.set(p, hint);
        return parts;
      }),
    )
      .filter((el) => el !== document.body && !isEmpty(el))
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    // Share of the page covered by pieces no taller than a generous block.
    let covered = 0;
    let cursor = 0;
    for (const el of chosen) {
      const r = el.getBoundingClientRect();
      if (r.height > maxH * 1.25) continue;
      const top = r.top + window.scrollY;
      const start = Math.max(top, cursor);
      if (top + r.height > start) covered += top + r.height - start;
      cursor = Math.max(cursor, top + r.height);
    }
    return { name: way.name + (note.refined ? '+refine' : ''), chosen, parentHint, score: docH ? covered / docH : 0 };
  });

  // The first way that covers most of the page wins (a store's own section
  // markers beat tags, tags beat raw flow); if none does, the best cover wins.
  const asked = opts.prefer ? cuts.find((c) => c.name.replace(/\+refine$/, '') === opts.prefer && c.chosen.length >= 2 && c.score >= 0.33) : undefined;
  const best = asked || cuts.find((c) => c.score >= 0.6 && c.chosen.length >= 3) || [...cuts].sort((a, b) => b.score - a.score || b.chosen.length - a.chosen.length)[0];
  const strategy = best.name;
  const chosen = [...best.chosen];

  // Safety net for the header, one of the most wanted block types. A pinned header often sits in a
  // zero-height wrapper (zwift.com), which no walk through the page's rows ever reaches.
  const isHeader = (el: Element) => /^(header|nav)$/i.test(el.tagName) || el.getAttribute('role') === 'banner';
  if (!chosen.some((el) => isHeader(el) || el.querySelector('header, [role="banner"]'))) {
    const header = Array.from(document.querySelectorAll('header, [role="banner"]')).find((el) => {
      if (!isVisible(el)) return false;
      const r = el.getBoundingClientRect();
      const top = getComputedStyle(el).position === 'fixed' ? r.top : r.top + window.scrollY;
      return top <= 150 && r.width >= vw * 0.9 && r.height <= vh * 0.4;
    });
    if (header) chosen.unshift(header);
  }
  const parentHint = best.parentHint;

  const blocks: BlockInfo[] = [];
  chosen.slice(0, opts.maxBlocks).forEach((el, i) => {
    const ref = 'b' + (i + 1);
    el.setAttribute('data-secref', ref);
    const r = el.getBoundingClientRect();
    const own = typeHintFor(el);
    // A piece cut out of something larger says what it was cut from: the root
    // it came from, or the nearest header, footer, nav or marked section above it.
    let parent = parentHint.get(el) || null;
    for (let up = el.parentElement, n = 0; !parent && up && up !== document.body && n < 6; up = up.parentElement, n++) {
      const tag = up.tagName.toLowerCase();
      if (tag === 'header' || tag === 'footer' || tag === 'nav' || up.hasAttribute('data-section-type') || /^shopify-section-/.test(up.getAttribute('id') || '')) parent = typeHintFor(up, true);
    }
    if (parent === 'unknown') parent = null;
    const typeHint = own !== 'unknown' ? own : parent ? parent + '-part' : own;
    const raw = (el as HTMLElement).innerText || el.textContent || '';
    const text = raw.replace(/\s+/g, ' ').trim();
    const head = el.querySelector('h1, h2, h3');
    const cs = getComputedStyle(el);
    const transparent = (c: string) => c === 'transparent' || /rgba\(\d+, \d+, \d+, 0\)/.test(c);
    let bg = cs.backgroundColor;
    if (transparent(bg) && el.firstElementChild) bg = getComputedStyle(el.firstElementChild).backgroundColor;
    if (transparent(bg)) bg = getComputedStyle(document.body).backgroundColor;
    blocks.push({
      ref,
      index: i + 1,
      typeHint,
      parentType: parent,
      tag: el.tagName.toLowerCase(),
      id: el.getAttribute('id') || null,
      classes: typeof el.className === 'string' && el.className.trim() ? el.className.trim().slice(0, 200) : null,
      // A pinned element sits where the screen is, wherever the page has scrolled to.
      top: Math.round(cs.position === 'fixed' ? r.top : r.top + window.scrollY),
      height: Math.round(r.height),
      width: Math.round(r.width),
      // 2,000 characters: search indexes up to 4,000 and embeds 2,000, and a buy box's purchase options
      // (subscribe & save, delivery every N weeks) sit past the first 400. The API still serves 400.
      text: text.slice(0, 2000),
      textLength: text.length,
      headline: head ? (head.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160) : null,
      buttons: el.querySelectorAll('a.button, a.btn, button, [class*="button"], [class*="btn"], input[type="submit"]').length,
      images: el.querySelectorAll('img, picture').length,
      videos: el.querySelectorAll('video, iframe[src*="youtube"], iframe[src*="vimeo"], iframe[src*="videopress"]').length,
      bg,
    });
  });

  const scores: Record<string, number> = {};
  for (const c of cuts) scores[c.name] = Math.round(c.score * 100) / 100;
  return { strategy, coverage: Math.round(best.score * 100) / 100, scores, docHeight: docH, viewportWidth: vw, blocks, dropped: Math.max(0, chosen.length - opts.maxBlocks) };
}

/** Detect platform, theme, page builder and third-party apps from what the page loaded. */
export function detectSite(): SiteInfo {
  const w = window as unknown as Record<string, any>;
  const parts: string[] = [];
  for (const s of Array.from(document.scripts)) parts.push(s.src || (s.textContent || '').slice(0, 6000));
  for (const l of Array.from(document.querySelectorAll('link[href]'))) parts.push(l.getAttribute('href') || '');
  for (const f of Array.from(document.querySelectorAll('iframe[src]'))) parts.push(f.getAttribute('src') || '');
  const genEl = document.querySelector('meta[name="generator"]') as HTMLMetaElement | null;
  const gen = genEl ? genEl.content : '';
  parts.push(gen);
  const hay = parts.join('\n').toLowerCase();
  const has = (s: string) => hay.includes(s);

  let platform = 'unknown';
  let theme: Record<string, unknown> | null = null;
  let builder: string | null = null;

  if (w.Shopify || has('cdn.shopify.com')) {
    platform = 'shopify';
    const t = w.Shopify && w.Shopify.theme;
    if (t) theme = { name: t.name, id: t.id, schema_name: t.schema_name, schema_version: t.schema_version, theme_store_id: t.theme_store_id, role: t.role };
  } else if (document.body.classList.contains('woocommerce') || document.body.classList.contains('woocommerce-page') || (has('woocommerce') && has('/wp-content/'))) {
    platform = 'woocommerce';
  } else if (has('/wp-content/') || gen.toLowerCase().includes('wordpress')) {
    platform = 'wordpress';
  } else if (document.documentElement.hasAttribute('data-wf-site') || has('webflow')) {
    platform = 'webflow';
  } else if (gen.toLowerCase().includes('framer') || has('framerusercontent.com')) {
    platform = 'framer';
  } else if ((w.Static && w.Static.SQUARESPACE_CONTEXT) || has('squarespace.com')) {
    platform = 'squarespace';
  } else if (has('wixstatic.com') || has('parastorage.com')) {
    platform = 'wix';
  } else if (has('bigcommerce.com')) {
    platform = 'bigcommerce';
  } else if (has('demandware') || has('salesforce-commerce')) {
    platform = 'salesforce-commerce-cloud';
  } else if (has('/static/version') && has('mage/')) {
    platform = 'magento';
  } else if (has('/_next/')) {
    platform = 'nextjs';
  } else if (document.querySelector('#__nuxt')) {
    platform = 'nuxt';
  }

  if (platform === 'wordpress' || platform === 'woocommerce') {
    const m = hay.match(/\/wp-content\/themes\/([a-z0-9_-]+)\//);
    if (m) theme = { name: m[1] };
    if (has('elementor')) builder = 'elementor';
    else if (has('js_composer')) builder = 'wpbakery';
    else if (has('divi')) builder = 'divi';
    else if (has('bricks')) builder = 'bricks';
  }
  if (platform === 'shopify') {
    if (has('gempages')) builder = 'gempages';
    else if (has('pagefly')) builder = 'pagefly';
    else if (has('getshogun')) builder = 'shogun';
    else if (has('replo')) builder = 'replo';
  }

  const APPS: Array<[string, RegExp]> = [
    ['Klaviyo', /klaviyo|_learnq/],
    ['Recharge', /rechargepayments|rechargeapps/],
    ['Skio', /skio\.com|skio-subscriptions|getskio/],
    ['Loop Subscriptions', /loopwork\.co|loopsubscriptions/],
    ['Rebuy', /rebuyengine/],
    ['Gorgias', /gorgias/],
    ['Judge.me', /judge\.me|judgeme/],
    ['Loox', /loox\.io/],
    ['Okendo', /okendo/],
    ['Yotpo', /yotpo/],
    ['Stamped', /stamped\.io/],
    ['Hotjar', /hotjar/],
    ['Microsoft Clarity', /clarity\.ms/],
    ['Google Tag Manager', /googletagmanager\.com\/gtm\.js/],
    ['Google Analytics', /gtag\/js|google-analytics\.com|googletagmanager\.com\/gtag/],
    ['Meta Pixel', /connect\.facebook\.net|fbq\(/],
    ['TikTok Pixel', /analytics\.tiktok\.com|ttq\./],
    ['Pinterest Tag', /pintrk|ct\.pinterest\.com/],
    ['Snap Pixel', /sc-static\.net|snaptr\(/],
    ['Attentive', /attn\.tv|attentivemobile/],
    ['Postscript', /postscript\.io/],
    ['Privy', /privy\.com|privymktg/],
    ['Justuno', /justuno/],
    ['Shopify Inbox', /shopify-chat|inbox\.shopify/],
    ['Intelligems', /intelligems/],
    ['Triple Whale', /triplewhale/],
    ['Northbeam', /northbeam/],
    ['Elevar', /elevar/],
    ['Wishlist Plus', /swymrelay|swym/],
    ['Klarna', /klarna/],
    ['Afterpay', /afterpay/],
    ['Sezzle', /sezzle/],
    ['Shop Pay', /shop\.app|shopifypay|shop-pay/],
    ['PayPal', /paypal\.com/],
    ['Tolstoy', /gotolstoy/],
    ['Vimeo', /player\.vimeo\.com/],
    ['YouTube', /youtube\.com\/embed|youtube-nocookie/],
    ['VideoPress', /videopress\.com/],
    ['Typeform', /typeform/],
    ['HubSpot', /hs-scripts\.com|hsforms|hubspot/],
    ['Mailchimp', /chimpstatic|mailchimp|list-manage/],
    ['ActiveCampaign', /activehosted|activecampaign/],
    ['Zendesk', /zendesk|zdassets/],
    ['Intercom', /intercom/],
    ['Tidio', /tidio/],
    ['Crisp', /crisp\.chat/],
    ['Kali Forms', /kaliforms/],
    ['Cookie consent (OneTrust)', /onetrust|cookielaw\.org/],
    ['Cookie consent (Cookiebot)', /cookiebot/],
    ['Cookie consent (Pandectes)', /pandectes/],
    ['Weglot', /weglot/],
    ['Smile.io', /smile\.io/],
    ['LoyaltyLion', /loyaltylion/],
    ['Bold', /boldapps|boldcommerce/],
    ['Globo', /globosoftware/],
    ['Fera', /fera\.ai/],
  ];
  const apps = APPS.filter(([, re]) => re.test(hay)).map(([n]) => n);

  return {
    platform,
    theme,
    builder,
    apps,
    currency: (w.Shopify && w.Shopify.currency && w.Shopify.currency.active) || null,
    locale: (w.Shopify && w.Shopify.locale) || document.documentElement.lang || null,
  };
}

/**
 * The page's links for a site retake that looks for new pages (src/discover.ts, rankNew), each with where it sits:
 * the menu (header, navigation, menu drawers), the footer, or the page's body (banners, buttons, product cards). An
 * announcement bar counts as body: it puts forward today's campaign. Links on the store's own subdomains
 * (go.brand.com) count too. The capture keeps the same-origin ones as its plain links, which a first crawl uses to find
 * a store's collection and product pages on platforms that publish no feed. Runs in the page: nothing from outside it.
 */
export function collectPlacedLinks(max: number): { url: string; place: 'menu' | 'body' | 'footer' }[] {
  const own = location.hostname.toLowerCase().replace(/^www\./, '');
  const seen = new Set<string>();
  const out: { url: string; place: 'menu' | 'body' | 'footer' }[] = [];
  const ANNOUNCEMENT = '[class*="announcement" i],[id*="announcement" i]';
  const FOOTER = 'footer,[role="contentinfo"],.shopify-section-group-footer-group,[id^="shopify-section"][id*="footer" i]';
  const MENU = 'header,nav,[role="navigation"],[role="banner"],.shopify-section-group-header-group,[id^="shopify-section"][id*="header" i],[id*="menu-drawer" i],[class*="menu-drawer" i],[class*="mega-menu" i]';
  const within = (a: Element, selector: string) => {
    try {
      return Boolean(a.closest(selector));
    } catch {
      return false;
    }
  };
  for (const a of Array.from(document.querySelectorAll('a[href]'))) {
    let u: URL;
    try {
      u = new URL((a as HTMLAnchorElement).href, location.href);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== own && !host.endsWith('.' + own)) continue;
    u.hash = '';
    const key = host + u.pathname.replace(/\/+$/, '') + u.search;
    if (seen.has(key)) continue;
    seen.add(key);
    const place = within(a, ANNOUNCEMENT) ? 'body' : within(a, FOOTER) ? 'footer' : within(a, MENU) ? 'menu' : 'body';
    out.push({ url: u.toString(), place });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Is this page a wall instead of the store? A human check ("press and hold"),
 * an access-denied page or a geo-block often answers 200 OK and would pass for
 * a captured page. We only recognise walls, we never try to get past one.
 * Walls are short pages, which keeps a store that merely mentions "access
 * denied" somewhere in its help text from matching.
 */
export function detectWall(): { kind: string; text: string } | null {
  const text = ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').trim();
  if (text.length > 1500) return null;
  const hay = `${document.title || ''} ${text}`;
  const tests: [string, RegExp][] = [
    ['human-check', /verify (that )?you('| a)?re (a |not a )?(human|robot)|press (&|and) hold|are you a robot|complete the security check|checking (if the site connection is secure|your browser)|just a moment|needs to review the security of your connection/i],
    ['access-denied', /access (to this page has been |is )?denied|you don.?t have permission to access|request unsuccessful|pardon our interruption|unusual traffic|has been blocked|sorry, you have been blocked/i],
    ['geo-block', /restricted access|(not available|unavailable|cannot visit|can.?t visit|not accessible|do not ship|don.?t ship).{0,60}(your (current )?(location|country|region))/i],
    // The site fell over (mytheresa.com: "Something went wrong", a "report issue" button and nothing else).
    ['error-page', /something went wrong|an (unexpected )?error (has )?occurred|internal server error|service (is )?(temporarily )?unavailable|we.?re sorry, (something|an error|this page)/i],
    // A country chooser instead of the store (canyon.com: "Choose your location and language").
    ['location-gate', /(choose|select|pick) your (location|country|region|shipping destination|delivery country)|where (do you want|would you like) (us )?to (ship|deliver)/i],
  ];
  for (const [kind, re] of tests) if (re.test(hay)) return { kind, text: text.slice(0, 120) };
  // Elements that exist only on a challenge page.
  if (document.querySelector('#px-captcha, #challenge-form, #challenge-stage, .cf-browser-verification, iframe[src*="captcha-delivery"]')) {
    return { kind: 'human-check', text: text.slice(0, 120) };
  }
  // A reCAPTCHA or hCaptcha frame also sits, hidden and empty, on any page with
  // a protected form (stores with a newsletter box were failed as walls). Only
  // a frame that is actually shown, at challenge size, counts.
  for (const f of Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[src*="hcaptcha.com"], iframe[src*="recaptcha/api2/bframe"]'))) {
    const r = f.getBoundingClientRect();
    const cs = getComputedStyle(f);
    if (r.width >= 200 && r.height >= 200 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0) return { kind: 'human-check', text: text.slice(0, 120) };
  }
  return null;
}

/**
 * Hide what is pinned to the screen, so it does not land on top of a
 * screenshot: chat bubbles, discount tabs, sticky headers, "choose your
 * country" dialogs and their backdrops. Made transparent, which moves nothing
 * on the page, and put back by restorePinned(). Nothing is clicked.
 *
 * With a block `ref`: everything pinned goes, except the block itself, what it
 * contains and what contains it (so a sticky header still gets its own shot).
 * Without one (the full-page picture): only `fixed` elements go, because at
 * the top of the page a sticky element sits in its natural place, and a header
 * pinned to the top stays because it is part of the design.
 *
 * A popup the page opened as a real dialog (`<dialog>.showModal()`, a popover)
 * dims the page with its `::backdrop`, which is no element: no scan finds it
 * and no inline style reaches it. So a rule is added to the page that makes
 * the backdrop of anything hidden here transparent too. Without it the popup
 * went and its dimming stayed: vollebak.com's sign-up dialog opens 30 seconds
 * in, and every block shot after that came out 70% darker.
 */
export function hidePinned(arg: { ref: string | null; rescan: boolean }): number {
  const w = window as unknown as { __secHidden?: [HTMLElement, string, string][]; __secPinned?: Set<HTMLElement>; __secRoots?: Set<ShadowRoot>; __secBackdrop?: CSSStyleSheet };
  for (const [el, value, priority] of w.__secHidden || []) {
    if (value) el.style.setProperty('opacity', value, priority);
    else el.style.removeProperty('opacity');
  }
  w.__secHidden = [];

  // Scans are remembered and added up, because reading every element's style
  // is the slow part (175 ms on a 19,000-element page) and because one scan is
  // not enough: many headers only become pinned once the page has scrolled, so
  // the caller scans at the top and again further down.
  const roots = (w.__secRoots = w.__secRoots || new Set<ShadowRoot>());
  if (arg.rescan || !w.__secPinned) {
    const found = w.__secPinned || new Set<HTMLElement>();
    const scan = (root: ParentNode) => {
      for (const el of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
        if (el.shadowRoot) {
          roots.add(el.shadowRoot);
          scan(el.shadowRoot);
        }
        const pos = getComputedStyle(el).position;
        if (pos === 'fixed' || pos === 'sticky') found.add(el);
      }
    };
    scan(document);
    w.__secPinned = found;
  }

  // What the browser itself holds in front of everything: an open modal dialog, an open popover.
  const inFront = (el: Element) => {
    try {
      return el.matches(':modal, :popover-open');
    } catch {
      return false;
    }
  };
  // One that opened after the last scan is pinned too, and was missed: a popup on a timer opens
  // between two block shots. Asking for these is cheap, so it is done every time.
  for (const root of [document, ...roots]) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('dialog[open], [popover]'))) if (inFront(el)) w.__secPinned.add(el);
  }
  // The backdrop of whatever is made transparent below goes with it. The rule follows the inline
  // style this function sets, so it stops by itself wherever that style is taken off again
  // (restorePinned, and the clip scripts that bring a popup back to record it).
  try {
    const sheet = (w.__secBackdrop = w.__secBackdrop || new CSSStyleSheet());
    if (!sheet.cssRules.length) sheet.replaceSync('[style*="opacity: 0 !important"]::backdrop { opacity: 0 !important; background: transparent !important; backdrop-filter: none !important; }');
    for (const root of [document, ...roots]) if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  } catch {
    // A browser without such style sheets: the shots are taken as before.
  }

  const block = arg.ref ? document.querySelector(`[data-secref="${arg.ref}"]`) : null;
  // Layout width, as in collectBlocks: a phone zoomed out by a page wider than the screen grows innerWidth.
  const vw = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
  const vh = window.innerHeight;
  for (const el of w.__secPinned) {
    if (!el.isConnected) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    // A pinned layer as large as the screen that sits behind the content (sticky, or fixed with no
    // stacking order of its own) is a backdrop: hiding it would blank the blocks that scroll over it.
    // A dialog's backdrop sits in front, which takes a positive z-index, or the browser's own top layer.
    const box = el.getBoundingClientRect();
    const fullScreen = box.width >= vw * 0.9 && box.height >= vh * 0.8;
    if (fullScreen && !inFront(el) && (cs.position === 'sticky' || !(parseInt(cs.zIndex, 10) > 0))) continue;
    if (block) {
      if (el === block || el.contains(block) || block.contains(el)) continue;
    } else {
      if (cs.position !== 'fixed') continue;
      // A header pinned to the top, possibly under an announcement bar, is part of the design.
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.top <= 120 && r.bottom <= vh * 0.5 && r.width >= vw * 0.9) continue;
    }
    // Transparent rather than `visibility: hidden`: a child can override visibility (zwift.com's menu
    // items did), nothing overrides a parent's opacity, and neither moves anything on the page.
    w.__secHidden.push([el, el.style.getPropertyValue('opacity'), el.style.getPropertyPriority('opacity')]);
    el.style.setProperty('opacity', '0', 'important');
  }
  return w.__secHidden.length;
}

export function restorePinned(): void {
  const w = window as unknown as { __secHidden?: [HTMLElement, string, string][] };
  for (const [el, value, priority] of w.__secHidden || []) {
    if (value) el.style.setProperty('opacity', value, priority);
    else el.style.removeProperty('opacity');
  }
  w.__secHidden = [];
}

export function pageMeta(): PageMeta {
  const q = (s: string) => document.querySelector(s);
  const content = (s: string) => {
    const el = q(s) as HTMLMetaElement | null;
    return el ? el.content : null;
  };
  const h1 = q('h1');
  const canon = q('link[rel="canonical"]') as HTMLLinkElement | null;
  return {
    title: document.title,
    description: content('meta[name="description"]') || content('meta[property="og:description"]'),
    canonical: canon ? canon.href : null,
    ogImage: content('meta[property="og:image"]'),
    lang: document.documentElement.lang || null,
    h1: h1 ? (h1.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200) : null,
  };
}

/**
 * A recipe's places (CaptureRecipe.hideAt, src/recipe.ts): where people marked a popup or a banner over a
 * block on an earlier capture. At each, the layer floating there now is hidden: the outermost element
 * around the point that is pinned to the screen (fixed), a dialog, or laid over the page (absolute, in
 * front, and either large or named like a popup). Never the page's own flow, never a wrapper of the whole
 * page, never a header with its menu: with nothing floating there, nothing is hidden. Returns what it hid.
 */
export function hideFloatingAt(arg: { points: { x: number; y: number }[] }): string[] {
  const hid: string[] = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docH = document.documentElement.scrollHeight;
  const POPUP = /popup|modal|overlay|dialog|newsletter|klaviyo|privy|attentive|justuno|optin|opt-in|signup|sign-up|subscribe|promo|cookie|consent|banner|toast|drawer|chat|lightbox|interstitial/i;
  const named = (el: Element) => POPUP.test(`${el.id} ${typeof el.className === 'string' ? el.className : ''} ${el.getAttribute('aria-label') || ''}`);
  const floating = (el: Element) => {
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed') return true;
    if (el.tagName === 'DIALOG' || el.getAttribute('role') === 'dialog' || el.getAttribute('role') === 'alertdialog' || el.getAttribute('aria-modal') === 'true') return true;
    if (cs.position !== 'absolute' || !(parseInt(cs.zIndex, 10) >= 10)) return false;
    const r = el.getBoundingClientRect();
    return named(el) || r.width * r.height >= vw * vh * 0.25;
  };
  const describe = (el: Element) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls.length ? `.${cls.join('.')}` : ''}`;
  };
  for (const p of arg.points) {
    window.scrollTo(0, Math.max(0, p.y - vh / 2));
    const x = Math.min(vw - 1, Math.max(0, p.x * vw));
    const y = p.y - window.scrollY;
    if (y < 0 || y >= vh) continue;
    for (const hit of document.elementsFromPoint(x, y)) {
      let layer: Element | null = null;
      for (let el: Element | null = hit; el && el !== document.body && el !== document.documentElement; el = el.parentElement) if (floating(el)) layer = el;
      if (!layer) continue;
      const r = layer.getBoundingClientRect();
      if (getComputedStyle(layer).position !== 'fixed' && r.height > docH * 0.8) continue;
      if (r.top <= 120 && r.height < vh * 0.3 && r.width >= vw * 0.9 && layer.querySelectorAll('a').length > 4) continue;
      (layer as HTMLElement).style.setProperty('display', 'none', 'important');
      hid.push(`${describe(layer)} at ${Math.round(p.x * 100)}% across, ${Math.round(p.y)}px down`);
      break;
    }
  }
  window.scrollTo(0, 0);
  return hid;
}

/**
 * How far one block has got with loading (src/block-settle.ts asks several times a second before the block's
 * picture). `key` changes while the block's size, its elements or its pictures change. A picture counts only where
 * it is on screen and can be seen (a hidden second photo waits for a hover), and it is loaded once it shows its
 * real image: not a 1-pixel stand-in, nor a tiny blurred one stretched over the frame. A broken picture counts as
 * loaded, since waiting will not mend it. `loader` names a loading sign that can be seen: a skeleton, shimmer,
 * spinner or loader, or anything marked aria-busy.
 */
export function blockLoadState(ref: string): { key: string; pictures: number; loaded: number; loader: string | null; tall: boolean } | null {
  const el = document.querySelector(`[data-secref="${ref}"]`);
  if (!el) return null;
  type Visible = Element & { checkVisibility?: (o: Record<string, boolean>) => boolean };
  const seen = (e: Element) => {
    const v = e as Visible;
    return !v.checkVisibility || v.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
  };
  const vh = window.innerHeight;
  const box = el.getBoundingClientRect();
  let pictures = 0;
  let loaded = 0;
  for (const img of Array.from(el.querySelectorAll('img'))) {
    const r = img.getBoundingClientRect();
    if (r.width < 40 || r.height < 40 || r.bottom <= 0 || r.top >= vh || !seen(img)) continue;
    pictures++;
    if (img.complete && (img.naturalWidth === 0 || (img.naturalWidth > 2 && img.naturalWidth * 8 >= r.width))) loaded++;
  }
  let loader: string | null = null;
  const signs = el.querySelectorAll('[aria-busy="true"], [class*="skeleton" i], [class*="shimmer" i], [class*="spinner" i], [class*="loading" i], [class*="loader" i]');
  for (const s of Array.from(signs).slice(0, 300)) {
    const r = s.getBoundingClientRect();
    if (r.width < 12 || r.height < 12 || r.bottom <= 0 || r.top >= vh || !seen(s)) continue;
    const word = (s.getAttribute('class') ?? '').split(/\s+/).find((c) => /skeleton|shimmer|spinner|loading|loader/i.test(c));
    loader = `${s.tagName.toLowerCase()}${word ? `.${word.slice(0, 60)}` : '[aria-busy]'}`;
    break;
  }
  const key = [Math.round(box.height / 4), el.getElementsByTagName('*').length, pictures, loaded, loader ?? ''].join('|');
  return { key, pictures, loaded, loader, tall: box.height > vh * 1.2 };
}
