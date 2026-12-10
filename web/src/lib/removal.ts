// Store removal requests (docs/STORE-REMOVAL.md): the rules the form on /bot, the confirm page, the staff queue and
// the emails share. Only a relative import, so node --test loads it (server/removal.test.ts).

import { esc, frame, P, SMALL, type ComposedEmail } from "./account-emails.ts";

/** At most this many other domains in one request, besides the store's own. */
export const MAX_OTHER_DOMAINS = 10;
/** How long a request may wait unverified before the store is shown again and the request is closed. */
export const UNVERIFIED_DAYS = 14;
/** The promise on /bot and in the terms, and the staff page's warning at half of it. */
export const REMOVAL_HOURS = 48;
export const WARN_HOURS = 24;

/**
 * A host as the block list compares it: lower case, no scheme, path, port or www. The same rule as host_key() in
 * migration 0047 and parseHostList in src/host-list.ts, so the form stores what the database matches.
 */
export function hostKey(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:[0-9]*$/, "")
    .replace(/^www\./, "")
    .replace(/\.+$/, "");
}

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME = new RegExp(`^(?=.{4,253}$)(?:${LABEL}\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$`);

/** A store's address as hostKey leaves it, if it is a real domain name; else null. */
export function storeHost(input: string): string | null {
  const host = hostKey(input);
  return HOSTNAME.test(host) ? host : null;
}

/** The "other domains" box: commas, spaces or new lines between them. Unique, without the store's own. */
export function parseOtherDomains(text: string, own: string): { hosts: string[]; bad: string[] } {
  const hosts: string[] = [], bad: string[] = [];
  for (const part of text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const host = storeHost(part);
    if (!host) bad.push(part.slice(0, 80));
    else if (host !== own && !hosts.includes(host)) hosts.push(host);
  }
  return { hosts, bad };
}

/** Loose: one @, something either side, a dot in the domain. The confirm link is the real check. */
export const isEmail = (s: string) => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/**
 * Whether an address speaks for a store: its domain is the store's, or one is a domain of the other (an address
 * at brand.com for shop.brand.com, or at eu.brand.com for brand.com). Counts as proof only once the address is
 * confirmed through the link in the reply: anyone can type an address.
 */
export function emailMatchesHost(email: string, host: string): boolean {
  const domain = hostKey(email.split("@").pop() ?? "");
  const store = hostKey(host);
  if (!domain.includes(".") || !store.includes(".")) return false;
  return domain === store || store.endsWith(`.${domain}`) || domain.endsWith(`.${store}`);
}

/** The line a requester adds to the store's robots.txt to show the store is theirs. */
export const robotsLine = (token: string) => `# blimp-removal: ${token}`;

/** Whether robots.txt text carries the line, anywhere, in any case. */
export const robotsHasLine = (robots: string, token: string) =>
  robots.split(/\r?\n/).some((l) => l.trim().toLowerCase() === robotsLine(token).toLowerCase());

export type RemovalScope = "store" | "ab";

const list = (hosts: string[]) => (hosts.length <= 1 ? hosts.join("") : `${hosts.slice(0, -1).join(", ")} and ${hosts[hosts.length - 1]}`);
const contactText = (contact: string | null) => (contact ? ` Write to ${contact} if you need us.` : "");
const contactHtml = (contact: string | null) =>
  contact ? ` Write to <a href="mailto:${esc(contact)}" style="color:#555;">${esc(contact)}</a> if you need us.` : "";

/**
 * The reply to a request from the form. `robots` holds each store's line for robots.txt. `matches`: the address is at
 * the store's own domain, so confirming it is all the proof needed.
 */
export function removalReceivedEmail(o: {
  hosts: string[]; scope: RemovalScope; confirmUrl: string; matches: boolean;
  robots: { host: string; line: string }[]; contact: string | null;
}): ComposedEmail {
  const stores = list(o.hosts);
  const subject = o.scope === "ab" ? `We received your request about A/B tests on ${stores}` : `We received your request to remove ${stores} from Blimp`;
  const now = o.scope === "ab"
    ? `We've stopped recording A/B tests on ${stores}. Within ${REMOVAL_HOURS} hours we delete the test records we hold.`
    : `${o.hosts.length > 1 ? "These stores are" : "The store is"} already hidden from Blimp, and our crawler won't visit again.`;
  const proof = o.matches
    ? "Your address is at the store's own domain, so confirming is all we need."
    : `To show the store is yours, reply from an address at the store's own domain, or add this line to its robots.txt:`;
  const after = o.scope === "ab"
    ? "The store's screenshots stay in Blimp. To have those removed too, send the form again and choose the whole store."
    : `Within ${REMOVAL_HOURS} hours of confirming, we delete its screenshots, recordings, A/B test records and everything else we hold about it, and write to you when it's done. We keep only the store's address on our block list, so we never capture it again, and this request as our record.`;
  const caches = "Search engines and social sites may keep their own copies of pictures for a while, which we can't remove, and our database backups keep a copy until they expire.";
  const notYou = "If you didn't ask for this, ignore this email or tell us, and we'll show the store again.";
  const robotsText = o.matches ? "" : `\n\n${o.robots.map((r) => `${r.host}/robots.txt:\n${r.line}`).join("\n\n")}`;
  const robotsHtml = o.matches ? "" : o.robots.map((r) => `    <p style="margin:0 0 4px;font-size:13px;color:#777;">${esc(r.host)}/robots.txt</p>
    <p style="margin:0 0 20px;padding:12px 14px;background:#f2f2f4;border-radius:10px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;word-break:break-all;">${esc(r.line)}</p>`).join("\n");

  const html = frame(o.scope === "ab" ? "We received your request" : "Your removal request", `    <p style="${P}">${esc(now)}</p>
    <p style="${P}">Confirm this request came from you:</p>
    <p style="margin:0 0 20px;"><a href="${esc(o.confirmUrl)}" style="display:inline-block;padding:12px 18px;background:#111;color:#fff;border-radius:10px;font-size:15px;font-weight:600;text-decoration:none;">Confirm the request</a></p>
    <p style="${P}">${esc(proof)}</p>
${robotsHtml}
    <p style="${P}">${esc(after)}</p>
    <p style="${SMALL}">${esc(caches)} ${esc(notYou)}${contactHtml(o.contact)}</p>`);
  const text = `${o.scope === "ab" ? "We received your request" : "Your removal request"}

${now}

Confirm this request came from you:
${o.confirmUrl}

${proof}${robotsText}

${after}

${caches} ${notYou}${contactText(o.contact)}
`;
  return { subject, html, text };
}


/** The note when a store's removal is done (server/store-removal.ts). */
export function removalDoneEmail(host: string, contact: string | null): ComposedEmail {
  const subject = `${host} is removed from Blimp`;
  const lead = `As you asked, we've removed ${host} from Blimp: its screenshots, recordings, A/B test records and everything else we held about it are deleted.`;
  const kept = "We keep only its address on our block list, so our crawler never visits again, and your request as our record.";
  const caches = "Search engines and social sites may keep their own copies of pictures for a while, which we can't remove, and our database backups keep a copy until they expire.";
  const html = frame("Your store is removed", `    <p style="${P}">${esc(lead)}</p>
    <p style="${P}">${esc(kept)}</p>
    <p style="${SMALL}">${esc(caches)}${contactHtml(contact)}</p>`);
  const text = `Your store is removed

${lead}

${kept}

${caches}${contactText(contact)}
`;
  return { subject, html, text };
}

/** The staff warning when requests have been open WARN_HOURS (server/removal-daily.ts). */
export function removalWarningEmail(requests: { host: string; status: string; hours: number }[], queueUrl: string): ComposedEmail {
  const n = requests.length;
  const subject = `${n} store removal request${n === 1 ? "" : "s"} open for ${WARN_HOURS} hours`;
  const lead = `We promise removal within ${REMOVAL_HOURS} hours. ${n === 1 ? "This request has" : "These requests have"} been open for ${WARN_HOURS} hours or more:`;
  const lines = requests.map((r) => `${r.host}: ${r.status}, ${r.hours} hours`);
  const html = frame("Removal requests waiting", `    <p style="${P}">${esc(lead)}</p>
    <ul style="margin:0 0 20px;padding-left:18px;font-size:15px;line-height:1.6;color:#555;">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
    <p style="margin:0;"><a href="${esc(queueUrl)}" style="color:#111;font-weight:600;">Open the queue</a></p>`);
  const text = `Removal requests waiting

${lead}

${lines.join("\n")}

${queueUrl}
`;
  return { subject, html, text };
}
