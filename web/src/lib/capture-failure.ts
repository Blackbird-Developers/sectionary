// Why a capture has nothing at one width, in words a reviewer reads. The crawler writes a width's error into the capture
// (captures.desktop or .mobile, `error`; src/capture-page.ts), the retake run notes it on the job (platform/src/retake-run.ts)
// and the review panel shows it (components/incoming-queue.tsx). One module, so the three say the same thing.

/** What the crawler writes when the page moved by itself while it was read: "page-left: reloaded itself", "page-left: went to <address>". */
export const PAGE_LEFT = "page-left";
/** Added to a page-left error when opening the page once more did not help. */
export const BOTH_TRIES = ", on both tries";
/** How a done retake's note begins when the page was captured at one width only. */
export const IN_PART = "Captured in part";
/** The widths as the review panel names them (its Web and Mobile buttons). */
export const WIDTH_WORD = { desktop: "web", mobile: "mobile" } as const;

/** The browser's own words for a page that is no longer the one being read: a navigation ended the page's scripts (Playwright). */
const BROWSER_LEFT = /Execution context was destroyed|interrupted by another navigation|most likely because of a navigation/i;

/** Whether a width's error says the page moved by itself while it was read: the crawler's words, or the browser's from a crawler before them. */
export function isPageLeft(error: string | null | undefined): boolean {
  return typeof error === "string" && (error.startsWith(`${PAGE_LEFT}:`) || BROWSER_LEFT.test(error));
}

/** An address as its origin and path only: its query can hold a visitor's token, and a trailing slash says nothing. Null when it is not a web address. */
function bare(address: string): string | null {
  try {
    const u = new URL(address);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.origin}${u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname}`;
  } catch {
    return null;
  }
}

/**
 * The crawler's error for a page that moved by itself while it was read: opened at `from`, now at `to`. "reloaded itself"
 * when it is back at the same address (a check that reloads the page once it has looked: www.nike.com/ie/retail on
 * 21 Dec 2026), otherwise where it went.
 */
export function pageLeftError(from: string, to: string): string {
  const now = bare(to);
  if (!now) return `${PAGE_LEFT}: left the page`;
  return `${PAGE_LEFT}: ${now === bare(from) ? "reloaded itself" : `went to ${now}`}`;
}

/** A page-left error in words: "the page reloaded itself while Blimp was reading it". Null for any other error. */
export function pageLeftInWords(error: string | null | undefined): string | null {
  if (!error || !isPageLeft(error)) return null;
  const twice = error.endsWith(BOTH_TRIES);
  const what = error.startsWith(`${PAGE_LEFT}:`) ? error.slice(PAGE_LEFT.length + 1, twice ? -BOTH_TRIES.length : undefined).trim() : null;
  const moved = what === null ? "reloaded or moved" : what === "reloaded itself" ? "reloaded itself" : what.startsWith("went to ") ? `moved to ${what.slice("went to ".length)}` : "moved";
  return `the page ${moved} while Blimp was reading it${twice ? BOTH_TRIES : ""}`;
}

/**
 * A page's reason in the crawl log, one part per width that failed ("desktop: page-left: reloaded itself; mobile: page-timeout";
 * src/capture-page.ts, capturePage), as its parts. Empty when the reason is not split by width.
 */
export function byWidth(reason: string | null | undefined): { viewport: keyof typeof WIDTH_WORD; error: string }[] {
  return (reason ?? "")
    .split(/;\s*(?=(?:desktop|mobile):)/)
    .map((p) => /^(desktop|mobile):\s*([\s\S]*)$/.exec(p.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ viewport: m[1] as keyof typeof WIDTH_WORD, error: m[2] }));
}

/** Why the crawler could not capture a page or a width, in words: what the store did, then the crawler's own words for it. */
export function failureInWords(reason: string | null | undefined): string {
  // A page that moved by itself at some width: each width in words, so the crawler's code for it is not what people read.
  const widths = byWidth(reason);
  if (widths.some((w) => isPageLeft(w.error))) return widths.map((w) => `the ${WIDTH_WORD[w.viewport]} version: ${failureInWords(w.error)}`).join("; ");
  const left = pageLeftInWords(reason);
  if (left) return left;
  const own = (reason ?? "").replace(/\s+/g, " ").trim();
  if (!own) return "the crawler does not say why";
  const short = own.length > 160 ? `${own.slice(0, 157)}…` : own;
  if (/http-(401|403|429|503)|human-check|access-denied/i.test(own)) return `the store refused the crawler (${short})`;
  if (/timeout|timed out/i.test(own)) return `the page took too long (${short})`;
  return short;
}

/** Why the panel has nothing at one width: "The web version did not capture: the page reloaded itself while Blimp was reading it." Null without an error. */
export function widthMissing(viewport: keyof typeof WIDTH_WORD, error: string | null | undefined): string | null {
  if (!error?.trim()) return null;
  const why = failureInWords(error).replace(/[.…]+$/, "");
  return `The ${WIDTH_WORD[viewport]} version did not capture: ${why}.${isPageLeft(error) ? " A retake opens it again." : ""}`;
}

/**
 * A done retake's note for a page captured at one width only, from its line in the crawl log, whose reason has one part
 * per width that failed ("desktop: page-left: reloaded itself"; src/capture-page.ts, capturePage): "Captured in part: the
 * web version did not capture (the page reloaded itself while Blimp was reading it)."
 */
export function inPartNote(reason: string | null | undefined): string {
  const parts = byWidth(reason);
  if (!parts.length) return `${IN_PART}.`;
  const said = parts.map((w) => `the ${WIDTH_WORD[w.viewport]} version did not capture (${failureInWords(w.error).replace(/[.…]+$/, "")})`);
  return `${IN_PART}: ${said.join("; ")}.`;
}
