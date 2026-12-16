// The links in a store's menus that are not in its page until a menu is opened (Ben, 15 Dec 2026).
//
// A site retake finds new pages from the links on the home page (src/discover.ts). Stores built with a script often
// put a drop-down's links in the page only once it opens: ouraring.com's Shop, Your Health and Why Oura hold its rings,
// sleep, stress and heart health pages, and none of them was in the page. So each worded control in the header is
// rested on, then pressed when that shows nothing new, and the page's links are read again.
//
// Desktop only, last of all: every picture and clip is on disk by then, so nothing captured changes. It never presses
// a link, and nothing for search, the cart or an account. The bot page says the crawler opens the navigation menu.
// Never throws: whatever goes wrong leaves the links read so far.
import type { Page } from 'playwright';
import { collectPlacedLinks } from './page-script.js';
import type { PlacedLink } from './discover.js';

/** `pageMs`: no further menu is tried once this long has passed; one takes `menuMs` at most. */
export const MENU_LIMITS = { menus: 8, links: 600, hoverMs: 400, pressMs: 800, pageMs: 25_000, menuMs: 5_000 };

/** Marks the header's worded controls that may open a menu (data-secmenu="0", "1", …), in the order they stand. Returns how each may be used. Runs in the page. */
export function markMenus(max: number): { label: string; press: boolean }[] {
  document.querySelectorAll('[data-secmenu]').forEach((e) => e.removeAttribute('data-secmenu'));
  const other = /close|search|cart|basket|\bbag\b|account|log ?in|sign ?in|sign ?up|wishlist|favou?rites|language|country|region|currency|chat|cookie|consent|accept|play|pause|next|previous/i;
  const controls = 'button,summary,[role="button"],[role="menuitem"],[aria-haspopup]:not([aria-haspopup="false"]),[aria-expanded]';
  const found: { label: string; press: boolean }[] = [];
  const taken = new Set<string>();
  for (const el of Array.from(document.querySelectorAll('header,nav,[role="banner"],[role="navigation"],.shopify-section-group-header-group'))
    .flatMap((area) => Array.from(area.querySelectorAll(controls)))) {
    if (found.length >= max) break;
    if (el.hasAttribute('data-secmenu') || el.closest('footer,form,[role="dialog"],[role="contentinfo"]')) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    // At the top of the page as it stands, and on screen: a closed drawer's own controls wait off to the side.
    if (r.width < 10 || r.height < 10 || r.top > 260 || r.bottom < 0 || r.right <= 0 || r.left >= window.innerWidth || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.05) continue;
    const label = ((el as HTMLElement).innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (!label || label.length > 40 || other.test(`${label} ${el.getAttribute('aria-label') || ''}`) || taken.has(label.toLowerCase())) continue;
    taken.add(label.toLowerCase());
    const link = el.closest('a[href]');
    const goes = Boolean(link && !/^(#|javascript:)/i.test(link.getAttribute('href') || ''));
    el.setAttribute('data-secmenu', String(found.length));
    // One that is a link, or holds one, would leave the page: only rested on.
    found.push({ label, press: !goes && !el.querySelector('a[href]') });
  }
  return found;
}

/**
 * The links the page's menus add to `have` once opened, each as a menu's. `at` is the address the page was captured
 * at: a page that has moved on since (a quick view's own address, say) is left alone, and one that moves while a menu
 * opens ends the search.
 */
export async function openedMenuLinks(page: Page, have: readonly PlacedLink[], at: string): Promise<PlacedLink[]> {
  const t0 = Date.now();
  const out: PlacedLink[] = [];
  const seen = new Set(have.map((l) => l.url));
  const bare = (u: string) => u.replace(/[?#].*$/, '');
  const here = () => bare(page.url()) === bare(at);
  const look = async (): Promise<number> => {
    const links = await page.evaluate(collectPlacedLinks, MENU_LIMITS.links);
    const fresh = links.filter((l) => !seen.has(l.url));
    for (const l of fresh) { seen.add(l.url); out.push({ url: l.url, place: 'menu' }); }
    return fresh.length;
  };
  try {
    if (!here()) return out;
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    // What came into the page since its links were read (a late list, say) is not a menu's: known, never a new page's place.
    const late = await page.evaluate(collectPlacedLinks, MENU_LIMITS.links);
    for (const l of late) if (!seen.has(l.url)) { seen.add(l.url); out.push(l); }
    const menus = await page.evaluate(markMenus, MENU_LIMITS.menus);
    for (let i = 0; i < menus.length && Date.now() - t0 < MENU_LIMITS.pageMs; i++) {
      const control = page.locator(`[data-secmenu="${i}"]`);
      if (!(await control.count())) continue;
      await control.hover({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(MENU_LIMITS.hoverMs);
      if (!here()) break;
      if (!(await look()) && menus[i].press) {
        await control.click({ timeout: 1500, noWaitAfter: true }).catch(() => {});
        await page.waitForTimeout(MENU_LIMITS.pressMs);
        if (!here()) break;
        await look();
      }
      // Closed again, so it does not lie over the next one's button.
      await page.keyboard.press('Escape').catch(() => {});
      await page.mouse.move(2, 600).catch(() => {});
      await page.waitForTimeout(150);
    }
  } catch { /* the links read so far */ }
  return out;
}
