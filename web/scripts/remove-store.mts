// remove-store (docs/STORE-REMOVAL.md, RM-06) from the command line: the same code as the button in the staff queue
// (/review/removals), for staff working from a terminal.
//
//   npm run remove-store -- <host>             what would go: rows per table, files, shared files kept
//   npm run remove-store -- <host> --apply     remove it: block, files, rows, CDN, record, requests resolved, requesters told
//
// Needs DATABASE_URL, and for --apply IMAGES_BUCKET, IMAGES_DISTRIBUTION_ID, S3_PUBLIC_BASE_URL and AWS credentials
// that may list and delete in the bucket and invalidate the distribution (server/removal-storage.ts). EMAIL_SENDING=ses
// to tell the requesters. Safe to run twice.

const args = process.argv.slice(2);
const host = args.find((a) => !a.startsWith("--"));
if (!host) {
  console.error("Usage: npm run remove-store -- <host> [--apply]");
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}

const { previewRemoval, removeStore, RemovalError } = await import("@/server/store-removal");
try {
  const preview = await previewRemoval(host);
  const rows = Object.entries(preview.rows).filter(([, n]) => Number(n) > 0);
  console.log(`${preview.host}: ${rows.length ? rows.map(([t, n]) => `${t} ${n}`).join(", ") : "no rows"}; ${preview.files} file(s) the rows point at${preview.shared ? `, ${preview.shared} shared with another store (kept)` : ""}, plus whatever is under its folders.`);
  if (!args.includes("--apply")) {
    console.log("Dry run: nothing changed. Add --apply to remove it.");
    process.exit(0);
  }
  const r = await removeStore(host, { kind: "cli" });
  const deletedRows = Object.values(r.rows).reduce((a, b) => a + b, 0);
  console.log(`Removed ${r.host}: ${r.objectsDeleted} of ${r.objectsFound} file(s) deleted${r.objectsKept ? `, ${r.objectsKept} shared kept` : ""}, ${deletedRows} row(s) deleted (${Object.entries(r.rows).filter(([, n]) => n > 0).map(([t, n]) => `${t} ${n}`).join(", ") || "none"}), CDN ${r.cdn}, ${r.told} requester(s) told. Record ${r.id}.`);
  process.exit(0);
} catch (error) {
  console.error(error instanceof RemovalError ? error.message : error);
  process.exit(1);
}
