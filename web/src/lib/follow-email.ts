// The email about the stores an account follows (weekly or daily, as it chose on the A/B tests page's Following tab
// or its account page): what their A/B tests did since its last one, the latest first, grouped by store. Made from
// the account's alerts (server/follows.ts findAlerts), so it says only what the app shows that account: for a plan
// with A/B tests, each test as the library names it and what the store kept; for any other, only that a test
// started or ended, as a block's badge says. Never a price, shipping or offer test, never a tool's settings: the
// alerts cannot hold them. Pure: text and HTML made here, every value escaped; nothing is sent from here
// (server/follow-emails.ts, scripts/follow-emails.mts).

import type { AbAlert, FollowEmail, LibraryTestShown } from "@/contracts/api";

export type FollowEmailInput = {
  email: Exclude<FollowEmail, "off">;
  /** The latest alerts since `since`, as findAlerts lists them. */
  alerts: AbAlert[];
  /** How many there are in all; `alerts` lists the latest of them. */
  total: number;
  /** Where this email reaches back to (ISO 8601). */
  since: string;
  /** The site's own origin, for links: "https://getblimp.ai". */
  origin: string;
  /** The link that stops these emails (server/unsubscribe.ts). */
  unsubscribeUrl: string;
};

export type FollowEmailMessage = { subject: string; preheader: string; text: string; html: string };

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const day = (iso: string) => dateFormat.format(new Date(iso));
const letterOf = (i: number) => String.fromCharCode(65 + (i % 26));
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** "Sisterly", "Sisterly and MyZooBox", "Sisterly, MyZooBox and 3 more". */
function storesPhrase(brands: string[]): string {
  if (brands.length <= 1) return brands[0] ?? "";
  if (brands.length === 2) return `${brands[0]} and ${brands[1]}`;
  return `${brands[0]}, ${brands[1]} and ${brands.length - 2} more`;
}

/** What happened in the window, in a few words: "Went live 2 Dec", "Ended 20 Nov", "Went live 12 Nov, ended 20 Nov". */
function eventWords(alert: AbAlert): string {
  const started = alert.events.find((e) => e.kind === "started");
  const ended = alert.events.find((e) => e.kind === "ended");
  if (started && ended) return `Went live ${day(started.at)}, ended ${day(ended.at)}`;
  return ended ? `Ended ${day(ended.at)}` : `Went live ${day(alert.event.at)}`;
}

/** That a test started or ended, for a plan without A/B tests (as a block's badge says): "Started an A/B test on 4 Dec". */
function eventOnly(alert: AbAlert): string {
  const started = alert.events.find((e) => e.kind === "started");
  const ended = alert.events.find((e) => e.kind === "ended");
  if (started && ended) return `Ran an A/B test from ${day(started.at)} to ${day(ended.at)}`;
  return ended ? `Ended an A/B test on ${day(ended.at)}` : `Started an A/B test on ${day(alert.event.at)}`;
}

/** The test in a line, for a plan that shows it: our name for it, its versions, how long an ended one ran. */
function testWords(test: LibraryTestShown): string {
  const parts = [test.title, plural(test.variations.length, "version")];
  if (test.status === "ended") parts.push(`ran ${plural(test.days, "day")}`);
  return parts.join(" · ");
}

/** What the store kept, as our first capture after the test showed it: an observation, never a result. */
function outcomeWords(test: LibraryTestShown): string | null {
  const o = test.outcome;
  if (!o) return null;
  if (o.kind === "kept") return `Kept the original: the page was as before in our first capture after the test, ${day(o.block.capturedAt)}.`;
  const v = o.variation != null ? test.variations[o.variation] : undefined;
  if (!v) return null;
  return `Shipped version ${letterOf(o.variation!)}: “${v.name}” was on the page in our first capture after the test, ${day(o.block.capturedAt)}.`;
}

/** The alerts by store, each store where its latest news puts it. */
function byStore(alerts: AbAlert[]): { host: string; brand: string; alerts: AbAlert[] }[] {
  const stores = new Map<string, { host: string; brand: string; alerts: AbAlert[] }>();
  for (const a of alerts) {
    const s = stores.get(a.store.host) ?? { host: a.store.host, brand: a.store.brand, alerts: [] };
    s.alerts.push(a);
    stores.set(a.store.host, s);
  }
  return [...stores.values()];
}

/** The email, or null when there is nothing to say (no email is sent then). */
export function composeFollowEmail(input: FollowEmailInput): FollowEmailMessage | null {
  const { alerts, origin } = input;
  if (!alerts.length) return null;
  const total = Math.max(input.total, alerts.length);
  const stores = byStore(alerts);
  const kinds = new Set(alerts.map((a) => a.event.kind));
  const verb = kinds.size > 1 ? "started or ended" : kinds.has("ended") ? "ended" : "started";
  const subject =
    total === 1 ? `${stores[0].brand} ${verb} an A/B test` : `${total.toLocaleString("en-US")} A/B tests ${verb} at ${storesPhrase(stores.map((s) => s.brand))}`;
  const wentLive = alerts.filter((a) => a.events.some((e) => e.kind === "started")).length;
  const ended = alerts.filter((a) => a.events.some((e) => e.kind === "ended")).length;
  const counts = [wentLive && `${wentLive} went live`, ended && `${ended} ended`].filter(Boolean).join(", ");
  const preheader = `Since ${day(input.since)} at the stores you follow: ${counts}.`;
  const withTests = alerts.some((a) => a.test !== null);
  const more = total - alerts.length;
  const following = `${origin}/tests?view=following`;
  const settings = `${origin}/account?tab=emails`;
  const storeUrl = (host: string) => `${origin}/sites/${encodeURIComponent(host)}?tab=tests`;
  const often = input.email === "daily" ? "once a day" : "once a week";

  // ------------------------------------------------------------------ text
  const lines: string[] = ["A/B tests at the stores you follow", preheader, ""];
  for (const s of stores) {
    lines.push(`${s.brand} (${storeUrl(s.host)})`);
    for (const a of s.alerts) {
      if (a.test) {
        lines.push(`- ${eventWords(a)}: ${testWords(a.test)}`);
        const kept = outcomeWords(a.test);
        if (kept) lines.push(`  ${kept}`);
      } else {
        lines.push(`- ${eventOnly(a)}`);
      }
    }
    lines.push("");
  }
  if (more > 0) lines.push(`And ${plural(more, "more test")} on Blimp.`, "");
  lines.push(`${withTests ? "See every version side by side" : "Open Following on Blimp"}: ${following}`);
  if (!withTests) lines.push("", `What each test changes, where, for whom and every version side by side come with Pro: ${origin}/account?tab=plan`);
  lines.push(
    "",
    "--",
    `You get this email ${often}, when there is news, because you follow stores on Blimp.`,
    `How often: ${settings}`,
    `Stop these emails: ${input.unsubscribeUrl}`,
  );
  const text = lines.join("\n");

  // ------------------------------------------------------------------ HTML
  const e = escapeHtml;
  const link = (href: string, label: string, style = "color:#2f5bea;text-decoration:none;") => `<a href="${e(href)}" style="${style}">${e(label)}</a>`;
  const storeBlocks = stores
    .map((s) => {
      const items = s.alerts
        .map((a) => {
          const dot = a.event.kind === "ended" ? "#9a9aa2" : "#10b981";
          const kept = a.test ? outcomeWords(a.test) : null;
          const body = a.test
            ? `<p style="margin:0;font-size:12px;line-height:1.4;color:#777;">${e(eventWords(a))}</p>
          <p style="margin:2px 0 0;font-size:14px;line-height:1.45;color:#111;">${e(testWords(a.test))}</p>` +
              (kept ? `
          <p style="margin:4px 0 0;font-size:13px;line-height:1.45;color:#555;">${e(kept)}</p>` : "")
            : `<p style="margin:0;font-size:14px;line-height:1.45;color:#111;">${e(eventOnly(a))}</p>`;
          return `<div style="margin:10px 0 0;padding:0 0 0 14px;border-left:3px solid ${dot};">
          ${body}
        </div>`;
        })
        .join("\n");
      return `<div style="margin:0 0 20px;">
        <p style="margin:0;font-size:15px;font-weight:700;">${link(storeUrl(s.host), s.brand, "color:#111;text-decoration:none;")}</p>
        ${items}
      </div>`;
    })
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f6f6f7;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${e(preheader)}</div>
<div style="margin:0;padding:32px 16px;background:#f6f6f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px 28px;">
    <p style="margin:0 0 24px;font-size:18px;font-weight:800;letter-spacing:-0.04em;">blimp</p>
    <h1 style="margin:0 0 6px;font-size:20px;font-weight:700;">A/B tests at the stores you follow</h1>
    <p style="margin:0 0 24px;font-size:14px;line-height:1.5;color:#555;">${e(preheader)}</p>
    ${storeBlocks}
    ${more > 0 ? `<p style="margin:0 0 20px;font-size:14px;color:#555;">And ${e(plural(more, "more test"))} on Blimp.</p>` : ""}
    <p style="margin:4px 0 0;">${link(following, withTests ? "See every version side by side" : "Open Following on Blimp", "display:inline-block;padding:10px 16px;border-radius:10px;background:#111;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;")}</p>
    ${
      withTests
        ? ""
        : `<p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#555;">What each test changes, where, for whom and every version side by side come with ${link(`${origin}/account?tab=plan`, "Pro")}.</p>`
    }
    <p style="margin:28px 0 0;padding:16px 0 0;border-top:1px solid #eee;font-size:12px;line-height:1.5;color:#888;">
      You get this email ${e(often)}, when there is news, because you follow stores on Blimp.
      ${link(settings, "Change how often", "color:#888;")} · ${link(input.unsubscribeUrl, "Stop these emails", "color:#888;")}
    </p>
  </div>
</div>
</body>
</html>
`;
  return { subject, preheader, text, html };
}
