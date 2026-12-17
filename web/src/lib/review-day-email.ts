// The email to whoever settles disagreements between two reviewers (server/review-day-notice.ts). It names the stores and
// links to My day. Neither score is in it. Only a relative import, so node --test loads it (server/review-day-email.test.ts).

import { esc, frame, P, type ComposedEmail } from "./account-emails.ts";

const MOST = 10;

/** `stores`: the names of the stores two reviewers disagree on, at least one. */
export function settleEmail(stores: readonly string[], link: string): ComposedEmail {
  const one = stores.length === 1;
  const subject = one ? `Two reviews disagree on ${stores[0].replace(/\s+/g, " ")}` : `${stores.length} stores need you to settle a disagreement`;
  const heading = one ? "Two reviews disagree" : "Reviews disagree";
  const what = `Two reviewers scored ${one ? "this store" : "each of these stores"} far apart. Look at both reviews and give your own score: yours decides.`;
  const names = [...stores.slice(0, MOST), ...(stores.length > MOST ? [`and ${stores.length - MOST} more`] : [])];
  const html = frame(heading, `    <p style="${P}">${esc(what)}</p>
    <p style="${P}">${names.map((n) => `<strong style="color:#111;">${esc(n)}</strong>`).join("<br>")}</p>
    <p style="margin:0;"><a href="${esc(link)}" style="display:inline-block;padding:10px 16px;border-radius:10px;background:#111;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">Open My day</a></p>`);
  const text = `${heading}\n\n${what}\n\n${names.map((n) => `- ${n}`).join("\n")}\n\nOpen My day: ${link}\n`;
  return { subject, html, text };
}
