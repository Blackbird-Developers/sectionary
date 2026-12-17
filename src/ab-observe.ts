// One store, read once (A/B test tracking brief, AB-03): its home page and, when that page
// loads a testing tool we read, the tool's script. Two plain requests, both through
// src/polite.ts (robots.txt, pacing, the block list), and, only when a test runs on chosen
// products, the store's public product list to find their pages (src/ab-products.ts, at most
// two more). Nothing else. No browser: nothing
// on the page runs and nothing is pressed, so the visit is never put into the store's
// experiment (Intelligems assigns visitors in their own browser) and cannot skew it.
// The bot page says the crawler does this (docs/bot-page.md; released together, BOT_VERSION 0.9; the product list, 1.1).
import type { AbObservation } from '../web/src/contracts/ab-tests.js';
import { findIntelligemsScript, readIntelligems } from './ab-intelligems.js';
import { chosenProductPages } from './ab-products.js';
import { testingToolsIn } from './ab-tools.js';
import { hostOf, laneFor, PoliteError, type Politeness } from './polite.js';

export type Store = { host: string; platform?: string | null };

/** Why a request failed, in a few words. */
function failure(e: unknown): string {
  const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'timeout';
  return String(err?.cause?.code ?? err?.cause?.message ?? err?.message ?? e).slice(0, 120);
}

/**
 * What the store's page says about its testing tools. Null for a store on the block list,
 * and for one whose home page sends visitors to a store on it: no request is made, or none
 * more, and nothing is recorded (brief: "No test data exists for a store on the block list").
 */
export async function observeStore(polite: Politeness, store: Store, now: () => Date = () => new Date()): Promise<AbObservation | null> {
  const host = store.host.trim().toLowerCase().replace(/^www\./, '');
  if (polite.isAbBlocked(host)) return null;
  const base = { host, observedAt: now().toISOString(), toolsSeen: [] as AbObservation['toolsSeen'] };

  let page: Response;
  try {
    page = await polite.fetch(`https://${host}/`, { headers: { accept: 'text/html,application/xhtml+xml' } }, laneFor(store.platform));
  } catch (e) {
    if (e instanceof PoliteError) return e.reason === 'blocklist' ? null : { ...base, status: 'refused', reason: e.reason };
    return { ...base, status: 'error', reason: failure(e) };
  }
  const pageUrl = page.url || `https://${host}/`;
  if (polite.isAbBlocked(hostOf(pageUrl))) {
    await page.body?.cancel();
    return null;
  }
  if (!page.ok) {
    await page.body?.cancel();
    return { ...base, status: 'error', reason: `page answered ${page.status}`, pageUrl };
  }
  let html: string;
  try {
    html = await page.text();
  } catch (e) {
    return { ...base, status: 'error', reason: failure(e), pageUrl };
  }

  const toolsSeen = testingToolsIn(html);
  const scriptUrl = findIntelligemsScript(html, pageUrl);
  if (!scriptUrl) {
    if (!toolsSeen.length) return { ...base, status: 'no-tool', pageUrl };
    return { ...base, status: 'unreadable', reason: toolsSeen.includes('intelligems') ? 'Intelligems script not found on the page' : 'no reader for this tool yet', pageUrl, toolsSeen };
  }
  if (!toolsSeen.includes('intelligems')) toolsSeen.unshift('intelligems');

  let script: Response;
  try {
    script = await polite.fetch(scriptUrl, { headers: { accept: '*/*' } });
  } catch (e) {
    if (e instanceof PoliteError) return { ...base, status: 'refused', reason: `script: ${e.reason}`, pageUrl, toolsSeen };
    return { ...base, status: 'error', reason: `script: ${failure(e)}`, pageUrl, toolsSeen };
  }
  if (!script.ok) {
    await script.body?.cancel();
    return { ...base, status: 'error', reason: `script answered ${script.status}`, pageUrl, toolsSeen };
  }
  let body: string;
  try {
    body = await script.text();
  } catch (e) {
    return { ...base, status: 'error', reason: `script: ${failure(e)}`, pageUrl, toolsSeen };
  }
  const reading = readIntelligems({ script: body, scriptUrl, html });
  // A tool that stops publishing its configuration (brief, risks: "Tools can close the door") shows up here.
  if (!reading) return { ...base, status: 'unreadable', reason: 'no configuration in the Intelligems script', pageUrl, toolsSeen };
  // A test on chosen products: their pages, from the product list of the site the home page landed on.
  return { ...base, status: 'ok', pageUrl, toolsSeen, reading: await chosenProductPages(polite, new URL(pageUrl).origin, reading, laneFor(store.platform)) };
}
