// Store design profiles (L3, SEC-31 brief sections 4.4 and 7.3), by hand:
//
//   npm run profile-sites                 # every store with page styles
//   npm run profile-sites -- --host x.com # one store
//
// The work is in web/src/server/profile-sites.ts, which the app also runs a little after an approval
// (web/src/server/design-rebuild.ts), so this is rarely needed: after a change to how a profile is
// built, or to look at one store's.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { profileSites } from "../../web/src/server/profile-sites.ts";

export * from "../../web/src/server/profile-sites.ts";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const at = process.argv.indexOf("--host");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const n = await profileSites(sql, { host: at >= 0 ? process.argv[at + 1] : undefined, log: console.log });
    console.log(`Wrote ${n} store design profile(s).`);
  } finally { await sql.end(); }
}
