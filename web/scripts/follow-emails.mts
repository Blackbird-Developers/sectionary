// The email about followed stores (docs/CONTRACTS.md, "Following stores"): every account due one now, with news
// to tell (server/follow-emails.ts), from the database in DATABASE_URL.
//
//   npm run follow-emails                      # from web/: a dry run. Writes each email (.html, .txt) to a new
//                                              # folder in the system's temp folder; sends nothing, changes nothing
//   npm run follow-emails -- --out <folder>    # the dry run's emails into that folder
//   npm run follow-emails -- --send            # not yet: there is no email sender (docs/OPS.md, "Email about
//                                              # followed stores"); it stops before anything goes out
//
// Links use NEXT_PUBLIC_SITE_URL (http://localhost:3000 without it); "Stop these emails" links need
// AUTH_ENCRYPTION_KEY, the same as the web app's. Addresses are printed masked. Exit 0 when the run finished.

import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dueFollowEmails } from "@/server/follow-emails";
import { configuredOrigin } from "@/server/site-url";
import { unsubscribeConfigured } from "@/server/unsubscribe";

const args = process.argv.slice(2);
const send = args.includes("--send");
const outAt = args.indexOf("--out");
const out = outAt >= 0 && args[outAt + 1] ? resolve(args[outAt + 1]) : join(tmpdir(), `blimp-follow-emails-${new Date().toISOString().replace(/[:.]/g, "-")}`);

/** "s•••@gmail.com": enough to tell accounts apart in the log, not the address. */
const masked = (address: string) => address.replace(/^(.)[^@]*(@.*)$/, "$1•••$2");

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set: there is no database to read the follows from.");
  process.exit(1);
}
if (!unsubscribeConfigured()) {
  console.error("AUTH_ENCRYPTION_KEY is not set: every email needs a working \"Stop these emails\" link.");
  process.exit(1);
}
if (send) {
  console.error(
    "--send: no email sender is set up yet, so nothing was sent. docs/OPS.md (\"Email about followed stores\") says what it needs.\n" +
      "Run without --send for a dry run that writes the emails to a folder.",
  );
  process.exit(2);
}

const origin = configuredOrigin() ?? "http://localhost:3000";
const now = new Date();
const due = await dueFollowEmails(now, origin);
if (!due.length) {
  console.log(`No email is due at ${now.toISOString()}: nobody follows a store with news since their last email, or everyone has it off.`);
  process.exit(0);
}

await mkdir(out, { recursive: true });
for (const [i, d] of due.entries()) {
  const name = `${String(i + 1).padStart(3, "0")}-${d.userId.slice(0, 8)}`;
  const head = [`To: ${masked(d.to)}`, `Subject: ${d.message.subject}`, ...Object.entries(d.headers).map(([k, v]) => `${k}: ${v}`), ""].join("\n");
  await writeFile(join(out, `${name}.html`), d.message.html);
  await writeFile(join(out, `${name}.txt`), `${head}\n${d.message.text}\n`);
  console.log(`${name}  ${d.email.padEnd(6)}  ${masked(d.to).padEnd(28)}  ${String(d.count).padStart(3)} test(s) since ${d.since.toISOString().slice(0, 10)}  “${d.message.subject}”`);
}
console.log(`\nDry run: ${due.length} email(s) written to ${out}. Nothing was sent and nothing was marked sent.`);
process.exit(0);
