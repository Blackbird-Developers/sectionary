import { contentChanged } from "@/server/content-version";
import { database } from "@/server/db";
import { emailConfigured, maskEmail, sendEmail } from "@/server/email";
import { CONTACT_EMAIL } from "@/lib/site";
import { removalDoneEmail, storeHost } from "@/lib/removal";
import { removalStorage, type RemovalStorage } from "@/server/removal-storage";

// remove-store (docs/STORE-REMOVAL.md, RM-06): everything Blimp holds about a store, gone, in this order:
//   1. the host is on the block list (added if not), so nothing new arrives while the rest runs;
//   2. its files in storage: every key its rows point at (store_object_urls, migration 0044), less keys another
//      store's rows share, and everything under its host's folder. Listed, counted, deleted. A file that fails to
//      delete stops the run here, with the rows kept, so running it again finds the rest;
//   3. its rows, in one transaction (remove_store_rows);
//   4. the CDN told to forget its files;
//   5. a removal record (store_removals) with the counts, and its requests marked resolved;
//   6. each requester told it is done.
// Safe to run twice: the second run finds nothing, deletes nothing, and records zeros.
// The staff queue (/review/removals) and `npm run remove-store` (scripts/remove-store.mts) both call removeStore.

export type RemovedBy = { kind: "staff"; userId: string } | { kind: "cli"; userId?: string | null };

export type RemovalRecord = {
  id: string; host: string; outcome: "done" | "failed";
  objectsFound: number; objectsDeleted: number; objectsKept: number; objectErrors: number;
  rows: Record<string, number>; cdn: string | null; note: string | null; told: number;
};

export class RemovalError extends Error {}

/** What a removal of the host would delete, before anyone presses the button. */
export async function previewRemoval(host: string): Promise<{ host: string; rows: Record<string, number>; files: number; shared: number }> {
  const k = storeHost(host);
  if (!k) throw new RemovalError("That isn't a store's address.");
  const sql = database();
  const [{ rows }] = await sql`SELECT store_rows(${k}) AS rows`;
  const urls = await sql`SELECT url, shared FROM store_object_urls(${k})`;
  return { host: k, rows: rows as Record<string, number>, files: urls.filter((u) => !u.shared).length, shared: urls.filter((u) => u.shared).length };
}

/**
 * A stored file address (the importer stores full addresses, platform/src/import.ts publicSrc) as its key in the
 * bucket: the path, less the public base's own path. Null for an address that is not under the base.
 */
export function keyOfUrl(url: string, base: string | null): string | null {
  try {
    const u = new URL(url, "http://relative.invalid");
    if (base) {
      const b = new URL(base);
      if (!url.startsWith("/") && u.host !== b.host) return null;
      const prefix = b.pathname.replace(/\/+$/, "");
      if (prefix && !u.pathname.startsWith(`${prefix}/`)) return null;
      return decodeURIComponent(u.pathname.slice(prefix.length + 1)) || null;
    }
    return decodeURIComponent(u.pathname.replace(/^\/+/, "")) || null;
  } catch {
    return null;
  }
}

export async function removeStore(host: string, by: RemovedBy, storage: RemovalStorage | null = removalStorage()): Promise<RemovalRecord> {
  const k = storeHost(host);
  if (!k) throw new RemovalError("That isn't a store's address.");
  if (!storage) throw new RemovalError("Storage isn't set up here (IMAGES_BUCKET, IMAGES_DISTRIBUTION_ID): nothing was removed.");
  const sql = database();
  const userId = by.userId ?? null;

  // 1. On the block list first.
  await sql`INSERT INTO blocked_hosts (host, source, added_by, note) VALUES (${k}, 'staff', ${userId}, 'remove-store')
    ON CONFLICT (host) DO UPDATE SET lifted_at = NULL, lifted_by = NULL, lift_note = NULL, updated_at = now()
    WHERE blocked_hosts.lifted_at IS NOT NULL`;
  const [request] = await sql`SELECT id FROM takedown_requests WHERE host_key(host) = ${k} AND status IN ('pending', 'verified') ORDER BY created_at LIMIT 1`;
  const [record] = await sql`INSERT INTO store_removals (host, request_id, by_kind, by_user) VALUES (${k}, ${request?.id ?? null}, ${by.kind}, ${userId}) RETURNING id`;
  const finish = async (o: Partial<RemovalRecord> & { outcome: "done" | "failed" }) => {
    await sql`UPDATE store_removals SET finished_at = now(), outcome = ${o.outcome}, objects_found = ${o.objectsFound ?? 0},
      objects_deleted = ${o.objectsDeleted ?? 0}, objects_kept = ${o.objectsKept ?? 0}, object_errors = ${o.objectErrors ?? 0},
      rows = ${sql.json(o.rows ?? {})}, cdn = ${o.cdn ?? null}, note = ${o.note ?? null} WHERE id = ${record.id}`;
  };

  // 2. Files.
  const urls = await sql`SELECT url, shared FROM store_object_urls(${k})`;
  const folders = (await sql`SELECT host FROM store_sites(${k})`).map((r) => `${String(r.host).toLowerCase()}/`);
  for (const f of [`${k}/`, `www.${k}/`]) if (!folders.includes(f)) folders.push(f);
  const kept = new Set(urls.filter((u) => u.shared).map((u) => keyOfUrl(u.url as string, storage.publicBase)).filter((x): x is string => Boolean(x)));
  const keys = new Set(urls.filter((u) => !u.shared).map((u) => keyOfUrl(u.url as string, storage.publicBase)).filter((x): x is string => Boolean(x)));
  let listed = 0;
  try {
    for (const folder of folders) for (const key of await storage.list(folder)) { keys.add(key); listed++; }
  } catch (error) {
    await finish({ outcome: "failed", objectsKept: kept.size, note: `listing the files failed: ${message(error)}` });
    throw new RemovalError(`Listing the store's files failed (${message(error)}). Nothing was deleted; try again.`);
  }
  for (const key of kept) keys.delete(key);
  const { deleted, errors } = await storage.remove([...keys]);
  if (errors.length) {
    await finish({ outcome: "failed", objectsFound: keys.size, objectsDeleted: deleted, objectsKept: kept.size, objectErrors: errors.length,
      note: `${errors.length} file(s) failed to delete, first: ${errors[0].key}: ${errors[0].message}` });
    throw new RemovalError(`${errors.length} of the store's ${keys.size} files failed to delete. Its rows are kept; run it again.`);
  }

  // 3. Rows.
  let rows: Record<string, number>;
  try {
    const [r] = await sql`SELECT remove_store_rows(${k}) AS rows`;
    rows = Object.fromEntries(Object.entries(r.rows as Record<string, number | string>).map(([t, n]) => [t, Number(n)]));
  } catch (error) {
    await finish({ outcome: "failed", objectsFound: keys.size, objectsDeleted: deleted, objectsKept: kept.size, note: `deleting the rows failed: ${message(error)}` });
    throw new RemovalError(`The files are gone, but deleting the rows failed (${message(error)}). Run it again.`);
  }
  contentChanged(sql);

  // 4. The CDN: the store's folders, and any file of it that sat outside them.
  const paths = [...folders.map((f) => `/${f}*`), ...[...keys].filter((key) => !folders.some((f) => key.startsWith(f))).map((key) => `/${key}`)];
  let cdn: string | null = null;
  try {
    cdn = keys.size || listed ? await storage.invalidate(paths) : "nothing to invalidate";
  } catch (error) {
    // The files are deleted, so the CDN's copies expire on their own within a day (the images' cache headers). Recorded, not fatal.
    cdn = `failed: ${message(error)}`;
  }

  // 5. The record and the requests.
  const outcome: RemovalRecord = { id: record.id as string, host: k, outcome: "done", objectsFound: keys.size, objectsDeleted: deleted,
    objectsKept: kept.size, objectErrors: 0, rows, cdn, note: null, told: 0 };
  await finish(outcome);
  const resolved = await sql`UPDATE takedown_requests SET status = 'resolved', resolved_at = now(), updated_at = now()
    WHERE host_key(host) = ${k} AND status IN ('pending', 'verified') RETURNING email`;

  // 6. Tell each requester, once per address.
  const addresses = [...new Set(resolved.map((r) => String(r.email).trim()).filter((e) => e.includes("@")))];
  if (emailConfigured()) {
    for (const to of addresses) {
      try {
        await sendEmail({ to, ...removalDoneEmail(k, CONTACT_EMAIL) });
        outcome.told++;
      } catch (error) {
        console.error("[removal] the email after a removal failed", maskEmail(to), message(error));
      }
    }
  }
  return outcome;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

