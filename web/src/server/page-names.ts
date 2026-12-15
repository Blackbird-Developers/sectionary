import { database } from "@/server/db";
import { ReviewError, type Reviewer } from "@/server/reviews";
import { contentChanged } from "@/server/content-version";
import { isPageName, nameFromAddress, nameOf, UNNAMED_TYPES } from "@/lib/page-names";
import type { NamedPage } from "@/lib/incoming";

// What a page is called (lib/page-names.ts, migration 0052), set by a staff member in Incoming. The name
// stays with the page: the next capture of it has the same one, and Claude is shown it as an example when
// it names other pages (platform/src/name-pages.ts). Reading names is server/page-named.ts.

type Person = Extract<Reviewer, { kind: "person" }>;

/**
 * A staff member names a page, or (`name: null`) gives it back to Blimp. What Blimp had called it is kept beside the
 * person's name: it is the correction Claude learns from, and what the page goes back to.
 */
export async function setPageName(by: Person, input: Record<string, unknown>): Promise<NamedPage> {
  const host = typeof input.host === "string" ? input.host.trim().toLowerCase().slice(0, 200) : "";
  const url = typeof input.url === "string" ? input.url.slice(0, 2000) : "";
  const name = input.name ?? null;
  if (!host || !url) throw new ReviewError("Say which page: its store and address.", 400, "BAD_REQUEST");
  if (name !== null && !isPageName(name)) throw new ReviewError("That is not one of the page names.", 400, "BAD_REQUEST");
  const sql = database();
  const out = await sql.begin(async (tx): Promise<NamedPage> => {
    const [p] = await tx`SELECT p.site_id, p.match_key, p.url,
        coalesce(c.incoming->'page'->>'type', p.type) AS type, coalesce(c.incoming->'page'->>'title', p.title) AS title,
        EXISTS (SELECT 1 FROM pages g WHERE g.site_id=p.site_id AND g.match_key=p.match_key AND g.live_capture_id IS NOT NULL) AS live
      FROM pages p JOIN sites s ON s.id=p.site_id
        LEFT JOIN LATERAL (SELECT incoming FROM captures WHERE page_id=p.id ORDER BY captured_at DESC LIMIT 1) c ON true
      WHERE s.host=${host} AND p.url=${url}`;
    if (!p) throw new ReviewError("No such page.", 404, "NOT_FOUND");
    const page = { url: p.url as string, type: p.type as string, title: (p.title as string | null) ?? null };
    const [kept] = await tx`SELECT name, source, was, was_source FROM page_names WHERE site_id=${p.site_id as string} AND match_key=${p.match_key as string} FOR UPDATE`;
    // What Blimp calls it without a person: its type or its address says so, else what Claude had said (kept as it was).
    const said = UNNAMED_TYPES.includes(page.type) ? nameFromAddress(page) : isPageName(page.type) ? page.type : null;
    const ai = kept?.source === "ai" ? (kept.name as string) : kept?.was_source === "ai" ? (kept.was as string | null) : null;
    const was = said ?? ai;
    const wasSource = said ? "address" : ai ? "ai" : null;

    if (name === null) {
      if (kept?.source === "person") {
        if (ai) await tx`UPDATE page_names SET name=${ai}, source='ai', was=NULL, was_source=NULL, set_by='claude', set_by_id=NULL, updated_at=now()
          WHERE site_id=${p.site_id as string} AND match_key=${p.match_key as string}`;
        else await tx`DELETE FROM page_names WHERE site_id=${p.site_id as string} AND match_key=${p.match_key as string}`;
      }
    } else {
      await tx`INSERT INTO page_names (site_id, match_key, name, source, was, was_source, set_by, set_by_id)
        VALUES (${p.site_id as string}, ${p.match_key as string}, ${name}, 'person', ${was}, ${wasSource}, ${by.label}, ${by.id})
        ON CONFLICT (site_id, match_key) DO UPDATE SET name=excluded.name, source='person', was=excluded.was, was_source=excluded.was_source,
          set_by=excluded.set_by, set_by_id=excluded.set_by_id, updated_at=now()`;
    }
    const now = nameOf(page, name !== null ? { name, source: "person" } : ai ? { name: ai, source: "ai" } : null);
    return { host, url, name: now?.name ?? null, source: now?.source ?? null, live: p.live === true };
  });
  // Users see the page under its new name at once.
  if (out.live) contentChanged(sql);
  return out;
}
