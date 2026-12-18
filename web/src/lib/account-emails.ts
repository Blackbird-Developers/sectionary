// The emails about deleting an account (server/delete-codes.ts sends the first, account/actions.ts and the staff
// page the second): the code that confirms it, and the note after it. Same look as the sign-in email Supabase
// sends (docs/email/sign-in-code.html), which lib/removal.ts shares. No imports, so node --test loads it (server/account-emails.test.ts).

export type ComposedEmail = { subject: string; html: string; text: string };

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const P = "margin:0 0 20px;font-size:15px;line-height:1.5;color:#555;";
export const SMALL = "margin:0;font-size:13px;line-height:1.5;color:#777;";

export function frame(heading: string, body: string): string {
  return `<!doctype html><html><body style="margin:0;padding:0;">
<div style="margin:0;padding:32px 16px;background:#f6f6f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111;">
  <div style="max-width:440px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px 28px;">
    <p style="margin:0 0 24px;font-size:18px;font-weight:800;letter-spacing:-0.04em;">blimp</p>
    <h1 style="margin:0 0 8px;font-size:20px;font-weight:700;">${esc(heading)}</h1>
${body}
  </div>
</div>
</body></html>`;
}

/** Where to write: the contact address when the site has one (NEXT_PUBLIC_CONTACT_EMAIL), else nothing. */
const contactLine = (contact: string | null, html: boolean) =>
  contact ? (html ? ` Write to <a href="mailto:${esc(contact)}" style="color:#555;">${esc(contact)}</a> if you need us.` : ` Write to ${contact} if you need us.`) : "";

/** The six-digit code that confirms deleting the account. `minutes` is how long it works. */
export function deleteCodeEmail(code: string, minutes: number, contact: string | null = null): ComposedEmail {
  const subject = `Your code to delete your Blimp account: ${code}`;
  const html = frame("Confirm deleting your account", `    <p style="${P}">Type this code on your Blimp account page to delete your account and everything in it. This can't be undone.</p>
    <p style="margin:0 0 20px;padding:16px 0;background:#f2f2f4;border-radius:12px;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:32px;font-weight:700;letter-spacing:0.3em;">${esc(code)}</p>
    <p style="${SMALL}">It works once, for ${minutes} minutes. If you didn't ask to delete your account, don't share this code with anyone: your account stays as it is.${contactLine(contact, true)}</p>`);
  const text = `Confirm deleting your account

Type this code on your Blimp account page to delete your account and everything in it. This can't be undone.

${code}

It works once, for ${minutes} minutes. If you didn't ask to delete your account, don't share this code with anyone: your account stays as it is.${contactLine(contact, false)}
`;
  return { subject, html, text };
}

/** The note after the delete. `by` says whether the person did it or staff did it at their request. */
export function accountDeletedEmail(by: "self" | "staff", contact: string | null = null): ComposedEmail {
  const subject = "Your Blimp account is deleted";
  const lead = by === "self" ? "You deleted your Blimp account." : "As you asked, we've deleted your Blimp account.";
  const what = "Your boards and Saved, the stores you followed, your API keys and every sign-in are gone.";
  const again = "You're welcome back any time: signing up with this address starts a fresh account.";
  const notYou = `If you didn't ask for this, someone may have access to your email: change its password.${contactLine(contact, false)}`;
  const html = frame("Your account is deleted", `    <p style="${P}">${esc(lead)} ${esc(what)}</p>
    <p style="${P}">${esc(again)}</p>
    <p style="${SMALL}">If you didn't ask for this, someone may have access to your email: change its password.${contactLine(contact, true)}</p>`);
  const text = `Your account is deleted

${lead} ${what}

${again}

${notYou}
`;
  return { subject, html, text };
}
