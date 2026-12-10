import { randomBytes, timingSafeEqual } from "node:crypto";
import { contentChanged } from "@/server/content-version";
import { database } from "@/server/db";
import { emailConfigured, maskEmail, sendEmail } from "@/server/email";
import { CONTACT_EMAIL } from "@/lib/site";
import { emailMatchesHost, removalReceivedEmail, robotsLine, type RemovalScope } from "@/lib/removal";

// Store removal requests from the form on /bot (docs/STORE-REMOVAL.md, RM-02). One row in takedown_requests per
// domain, sharing a submission id. Writing a row of scope 'store' blocks its host in the database at once (migration
// 0043): the store leaves every screen, API answer and MCP answer, and the crawler and importer skip it, before
// anyone has looked at the request. Then the requester confirms their address through the link in the reply, and a
// person verifies the request in the staff queue.

export type RemovalRequest = { email: string; host: string; others: string[]; reason: string; scope: RemovalScope };
export type Submitted = { submissionId: string; rows: { host: string; line: string }[] };

/** Saves the request and sends the reply. The reply never fails the request: the store is hidden either way. */
export async function submitRemoval(r: RemovalRequest, origin: string): Promise<Submitted> {
  const sql = database();
  const emailToken = randomBytes(18).toString("base64url");
  const hosts = [r.host, ...r.others];
  const { submissionId, rows } = await sql.begin(async (tx) => {
    const [{ id }] = await tx`SELECT gen_random_uuid() AS id`;
    const rows: { host: string; line: string }[] = [];
    for (const host of hosts) {
      const token = randomBytes(6).toString("hex");
      await tx`INSERT INTO takedown_requests (email, host, reason, source, scope, submission_id, verify_token, email_token)
        VALUES (${r.email}, ${host}, ${r.reason}, 'form', ${r.scope}, ${id}, ${token}, ${emailToken})`;
      rows.push({ host, line: robotsLine(token) });
    }
    return { submissionId: id as string, rows };
  });
  // The trigger already moved the stores' live captures and counted the change; this rebuilds the wall's set now.
  if (r.scope === "store") contentChanged(sql);
  await tellReceived(r, rows, `${origin}/bot/confirm?s=${encodeURIComponent(submissionId)}&t=${encodeURIComponent(emailToken)}`);
  return { submissionId, rows };
}

async function tellReceived(r: RemovalRequest, rows: Submitted["rows"], confirmUrl: string): Promise<void> {
  if (!emailConfigured()) return;
  try {
    await sendEmail({ to: r.email, ...removalReceivedEmail({
      hosts: rows.map((x) => x.host), scope: r.scope, confirmUrl, matches: emailMatchesHost(r.email, r.host), robots: rows, contact: CONTACT_EMAIL,
    }) });
  } catch (error) {
    console.error("[removal] the reply to a request failed", maskEmail(r.email), error instanceof Error ? error.message : error);
  }
}

export type Confirmation = { status: "invalid" } | { status: "confirmed"; hosts: string[]; verified: string[] };

const sameToken = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * The requester followed the link in the reply: their address is theirs. A pending request whose address is at the
 * store's own domain is verified by that (lib/removal.ts, emailMatchesHost); the others wait for staff. Doing it
 * twice changes nothing.
 */
export async function confirmRemoval(submissionId: string, token: string): Promise<Confirmation> {
  if (!/^[0-9a-f-]{36}$/i.test(submissionId) || !token || token.length > 64) return { status: "invalid" };
  const sql = database();
  return sql.begin(async (tx): Promise<Confirmation> => {
    const rows = await tx`SELECT id, email, host, status, email_token FROM takedown_requests WHERE submission_id = ${submissionId} FOR UPDATE`;
    if (!rows.length || !rows.every((r) => typeof r.email_token === "string" && sameToken(r.email_token, token))) return { status: "invalid" };
    const verified: string[] = [];
    for (const r of rows) {
      const proves = r.status === "pending" && emailMatchesHost(r.email as string, r.host as string);
      await tx`UPDATE takedown_requests SET email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now(),
        status = CASE WHEN ${proves} THEN 'verified' ELSE status END,
        verified_via = CASE WHEN ${proves} THEN 'email-domain' ELSE verified_via END,
        verified_at = CASE WHEN ${proves} THEN now() ELSE verified_at END
        WHERE id = ${r.id}`;
      if (proves || r.status === "verified" || r.status === "resolved") verified.push(r.host as string);
    }
    return { status: "confirmed", hosts: rows.map((r) => r.host as string), verified };
  });
}
