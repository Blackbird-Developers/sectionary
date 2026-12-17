import { SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2";

// The app's own emails, through Amazon SES (the same getblimp.ai identity Supabase's sign-in emails go out
// through). Sign-in emails stay with Supabase; this is for what Supabase cannot send: the code that confirms
// deleting an account and the email after it (delete-codes.ts, emails.ts).
//
// Credentials come from the ECS task role (sectionary-web-task: ses:SendEmail as getblimp.ai only, docs/AWS.md),
// never from a key in the app. Sending is on only with EMAIL_SENDING=ses on the service, set once that role is
// attached: until then emailConfigured() is false and the delete flow keeps using Supabase's code email.
// EMAIL_FROM changes the sender (default Blimp <login@getblimp.ai>).
//
// Tests set globalThis.blimpEmailTransport to catch the emails instead (scripts/deletion-acceptance.mts).

export type Email = { to: string; subject: string; html: string; text: string };
export type EmailTransport = (email: Email) => Promise<void>;

declare global {
  var blimpEmailTransport: EmailTransport | undefined;
  var blimpSes: SESv2Client | undefined;
}

export const emailConfigured = () => Boolean(globalThis.blimpEmailTransport) || process.env.EMAIL_SENDING === "ses";

const from = () => process.env.EMAIL_FROM?.trim() || "Blimp <login@getblimp.ai>";

function ses(): SESv2Client {
  globalThis.blimpSes ??= new SESv2Client({ region: process.env.SES_REGION || process.env.AWS_REGION || "eu-west-1" });
  return globalThis.blimpSes;
}

/** An address for logs: the first letter and the domain. */
export const maskEmail = (address: string) => address.replace(/^(.).*@/, "$1…@");

/** Sends one email. Throws when sending is off or SES refuses; callers decide whether that stops them. */
export async function sendEmail(email: Email): Promise<void> {
  if (globalThis.blimpEmailTransport) return globalThis.blimpEmailTransport(email);
  if (process.env.EMAIL_SENDING !== "ses") throw new Error("Email sending is off (EMAIL_SENDING is not ses).");
  await ses().send(new SendEmailCommand({
    FromEmailAddress: from(),
    Destination: { ToAddresses: [email.to] },
    Content: { Simple: {
      Subject: { Data: email.subject, Charset: "UTF-8" },
      Body: { Html: { Data: email.html, Charset: "UTF-8" }, Text: { Data: email.text, Charset: "UTF-8" } },
    } },
  }), { abortSignal: AbortSignal.timeout(10_000) });
}
