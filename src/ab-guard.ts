// Our browser never reports a visit to a store's A/B testing tool (docs/AB-PINNING.md).
//
// A page that runs a test runs the tool's script in our browser as in anyone's: the script deals us a version
// and reports the visit. Intelligems' own bot check knows only Google's crawlers, so without this guard every
// capture would count as one visitor in the store's test. Every browser context that opens a store's page gets
// it before its first page: the capture's (src/capture-page.ts), the clips try-out's (src/clips-try.ts) and the
// infrastructure smoke test's (ops/hello-capture.ts). The addresses are in src/ab-tools.ts (TEST_REPORT_ADDRESSES).
// The bot page says the crawler does this (docs/bot-page.md; released together, BOT_VERSION 0.9).
import type { BrowserContext, Page } from 'playwright';
import { isTestReport, previewMarkOf, reportEvents, TEST_REPORT_ADDRESSES, type PreviewMark } from './ab-tools.js';

/** The same addresses, as Chromium's own list of blocked addresses takes them. */
const BLOCKED_URLS = TEST_REPORT_ADDRESSES.map((a) => `*://${a}*`);
/**
 * How Playwright words the failure of a request either layer stopped: the route's as blocked by the client;
 * Chromium's list gives no text of its own, only its reason (the inspector), which Playwright uses instead.
 */
const STOPPED = /ERR_BLOCKED_BY_CLIENT|^inspector$/;

/**
 * Chromium's own list of blocked addresses, on one page. It works only with the page's network events switched
 * on, so they are, with no page content kept for them. A page that closed at once, or a browser without this
 * protocol: nothing to do, and the route still stands.
 */
async function blockListOn(context: BrowserContext, page: Page): Promise<void> {
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 });
    await cdp.send('Network.setBlockedURLs', { urls: BLOCKED_URLS });
  } catch {
    // the page is gone
  }
}

/**
 * Stops every report of a visit to a testing tool, in the whole context, from now until it closes. Two layers:
 *
 *   - Chromium's own list of blocked addresses, put on every page as it opens. From then on the browser itself
 *     stops a report before any route sees it, however it is sent (fetch, a fetch kept alive past the page, a
 *     beacon), also as the page navigates away (a redirect test, say), when a route can miss one: in a trial
 *     with the route alone, 4 beacons in 15 got out that way, and none with both;
 *   - a route on the whole context, for what a page sends before its list is in place, in its first moments.
 *     Playwright asks the newest route first, and every other route on our contexts falls back for what it
 *     does not stop itself, so this one is always reached.
 *
 * src/ab-versions-check.ts checks both. Put it on a context before its first page. Returns how many reports were
 * stopped, as far as Playwright saw them, and how many of those the route stopped; both kept up to date. `marks`
 * (additive, AB-09): for each report stopped, whether it said the visit was a preview (src/ab-tools.ts
 * previewMarked), read from the report as it was stopped. A pinned visit is used only when every one says so
 * (src/ab-pin-visit.ts); src/ab-pin-check.ts checks the reading for fetch, a fetch kept alive and a beacon.
 * `reports` (additive): each report stopped, as ReportSeen, so a visit that fails the mark can say why in the log.
 */
export type TestReports = { blocked: number; byRoute: number; marks: boolean[]; reports: ReportSeen[] };

/**
 * One report the guard stopped, as read when it was stopped (Ben, 9 Dec 2026: say why each report lacked the mark).
 * Never its body: only what tells one kind of report from another.
 */
export type ReportSeen = {
  /** What it says about preview (src/ab-tools.ts previewMarkOf). */
  mark: PreviewMark;
  /** Its address, host and path only: never the query, which may carry the visitor's ids. */
  where: string;
  method: string;
  /** Which layer stopped it: our route, or Chromium's own list of blocked addresses. */
  how: 'route' | 'list';
  /** Its content type, as the page sent it. */
  type: string;
  /** The size of the body the browser handed over. */
  bytes: number;
  /** The kinds of event it names (src/ab-tools.ts reportEvents). */
  events: string[];
};

export async function blockTestReports(context: BrowserContext): Promise<TestReports> {
  const seen: TestReports = { blocked: 0, byRoute: 0, marks: [], reports: [] };
  await context.route(isTestReport, (route) => {
    seen.byRoute++;
    return route.abort('blockedbyclient').catch(() => {});
  });
  context.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? '';
    const u = new URL(request.url());
    if (!STOPPED.test(failure) || !isTestReport(u)) return;
    seen.blocked++;
    let body: string | null = null;
    try {
      body = request.postData();
    } catch {
      // a body Playwright cannot read as text: not a preview's mark
    }
    const mark = previewMarkOf(body, request.url());
    seen.marks.push(mark === 'preview');
    let type = '';
    try {
      type = (request.headers()['content-type'] ?? '').slice(0, 60);
    } catch {
      // no headers to read
    }
    seen.reports.push({
      mark, where: (u.hostname + u.pathname).slice(0, 80), method: request.method(), how: /BLOCKED_BY_CLIENT/.test(failure) ? 'route' : 'list',
      type, bytes: body ? Buffer.byteLength(body) : 0, events: reportEvents(body),
    });
  });
  context.on('page', (page) => void blockListOn(context, page));
  await Promise.all(context.pages().map((page) => blockListOn(context, page)));
  return seen;
}
