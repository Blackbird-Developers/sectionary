// Shoppers' personal data in blocks already stored (docs/SHOPPER-DATA.md, PD-01 and PD-04).
//
//   npm run scrub-people                       # dry run: counts per type, writes nothing (PD-01's numbers, "before")
//   npm run scrub-people -- --sample FILE      # also a CSV of 100 random blocks per type, for staff to look at by eye
//   npm run scrub-people -- --write            # store the layout notes (PD-04)
//
// A block is a people section when its type is product-reviews, testimonials or ugc-gallery, or, while it has no
// type yet, when its theme section name or the free rule tagger says so (as at import, people-scrub.ts). For each:
//   text           becomes its structural note ("Section layout: reviews. rated 4.8 out of 5; ...")
//   headline       kept only when it is the store's own heading
//   outline        loses its words (headings and buttons of a review list are reviewers' titles)
//   ai_description anything quoted and any handle taken out; the tagger rewrites it on its next run, because the
//                  new text changes the block's input hash (npm run tag-blocks -- run)
//   ab_version_shots.text   the same note (owner's question 4)
// Then search_terms is refreshed, so no reviewer's name is left in the typo-correction vocabulary.
//
// After --write: `npm run tag-blocks -- run` (new descriptions from the layout only, PD-03), then `npm run embed`
// (new vectors from the new text and descriptions). Old rows stay in database backups until those expire.

import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import type { OutlineNode } from "../../web/src/contracts/manifest.js";
import { cleanDescription, isLayoutNote, isPeopleType, peopleKind, scrubPeople, type PeopleBlockType } from "../../web/src/lib/people-data.ts";
import { labelBlock } from "./rule-tagger.js";
import { wordless } from "./people-scrub.js";

type Row = {
  id: string; host: string; page_type: string; viewport: string; block_index: number; last_index: number; top: number; height: number;
  type_hint: string; block_type: string | null; text: string; headline: string | null; buttons: number; images: number; videos: number;
  outline: OutlineNode[] | null; ai_description: string | null; image_key: string | null;
};

/** The people section a stored block is, as the importer would decide it now, or null. */
export function storedPeopleKind(r: Pick<Row, "block_type" | "type_hint" | "page_type" | "block_index" | "last_index" | "top" | "height" | "text" | "headline" | "buttons" | "images" | "videos">): PeopleBlockType | null {
  const kind = peopleKind(r.block_type, r.type_hint);
  if (kind || r.block_type) return kind;
  const label = labelBlock({
    typeHint: r.type_hint, pageType: r.page_type, blockIndex: r.block_index, lastIndex: r.last_index, top: r.top, height: r.height,
    text: r.text ?? "", headline: r.headline, buttons: r.buttons, images: r.images, videos: r.videos,
  });
  return label && isPeopleType(label.blockType) ? label.blockType : null;
}

// Signs counted for PD-01. Rough on purpose: they say how much there is, not which block holds what; the eye sample does that.
const NAME = /\b[A-Z][a-z]{1,15} [A-Z]\.(?=\s|$)|\b[A-Z][a-z]{2,15} [A-Z][a-z]{2,15}\s+(?:verified|reviewed|\d{1,2}[/.]\d{1,2}[/.]\d{2,4})/;
const HANDLE = /(?:^|\s)@[a-z0-9_.]{3,}/i;
const SENSITIVE = /\b(?:acne|eczema|psoriasis|rosacea|dermatitis|pregnan\w*|postpartum|breastfeed\w*|menopaus\w*|cancer|chemo\w*|diabet\w*|anxiety|depress\w*|adhd|autis\w*|ibs|crohn\w*|arthritis|migraine\w*|weight loss|lost \d+ ?(?:lbs|pounds|kg)|plus[- ]size|my size \d+|church|muslim|hijab|halal|kosher|jewish|christian|disab\w*|wheelchair|hair loss|alopecia)\b/i;

type Tally = { blocks: number; notes: number; withText: number; name: number; handle: number; sensitive: number; verified: number; photos: number };
const emptyTally = (): Tally => ({ blocks: 0, notes: 0, withText: 0, name: 0, handle: 0, sensitive: 0, verified: 0, photos: 0 });

export function tallyBlock(t: Tally, r: Pick<Row, "text" | "headline" | "images">): void {
  t.blocks += 1;
  if (isLayoutNote(r.text)) { t.notes += 1; return; }
  const all = `${r.headline ?? ""}\n${r.text ?? ""}`;
  if (r.text?.trim()) t.withText += 1;
  if (NAME.test(all)) t.name += 1;
  if (HANDLE.test(all)) t.handle += 1;
  if (SENSITIVE.test(all)) t.sensitive += 1;
  if (/verified (?:buyer|purchase|reviewer|customer)/i.test(all)) t.verified += 1;
  if (r.images > 1) t.photos += 1;
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required (platform/.env)");
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const sampleAt = args.indexOf("--sample");
  const sampleFile = sampleAt >= 0 ? args[sampleAt + 1] : null;
  const sql = postgres(process.env.DATABASE_URL, { max: 2, prepare: false, onnotice: () => {} });
  const tallies = new Map<PeopleBlockType, Tally>();
  const picks = new Map<PeopleBlockType, { id: string; host: string; image: string | null; r: number }[]>();
  let total = 0, changed = 0, versions = 0;
  try {
    let after = "00000000-0000-0000-0000-000000000000";
    for (;;) {
      const rows = await sql<Row[]>`
        SELECT b.id, s.host, p.type AS page_type, b.viewport, b.block_index, b.top, b.height, b.type_hint, b.block_type, b.text, b.headline,
          b.buttons, b.images, b.videos, b.outline, b.ai_description, b.image_key,
          (SELECT max(b2.block_index) FROM blocks b2 WHERE b2.capture_id = b.capture_id AND b2.viewport = b.viewport) AS last_index
        FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
        WHERE b.id > ${after} ORDER BY b.id LIMIT 1000`;
      if (!rows.length) break;
      after = rows[rows.length - 1].id;
      for (const r of rows) {
        total += 1;
        const kind = storedPeopleKind({ ...r, last_index: Number(r.last_index) });
        if (!kind) continue;
        const t = tallies.get(kind) ?? emptyTally();
        tallyBlock(t, r);
        tallies.set(kind, t);
        // Reservoir of 100 per type: a fair sample whatever the order of the ids.
        const list = picks.get(kind) ?? [];
        const pick = { id: r.id, host: r.host, image: r.image_key, r: Math.random() };
        if (list.length < 100) list.push(pick);
        else { const worst = list.reduce((m, x, i) => (x.r > list[m].r ? i : m), 0); if (pick.r < list[worst].r) list[worst] = pick; }
        picks.set(kind, list);
        if (!write) continue;
        const s = scrubPeople({ blockType: kind, typeHint: r.type_hint, text: r.text ?? "", headline: r.headline, images: r.images, videos: r.videos, buttons: r.buttons, host: r.host }, kind);
        const outline = r.outline ? wordless(r.outline) ?? null : null;
        const description = r.ai_description ? cleanDescription(r.ai_description) : null;
        const same = s.text === r.text && s.headline === r.headline && description === r.ai_description && JSON.stringify(outline) === JSON.stringify(r.outline);
        if (same) continue;
        await sql.begin(async (tx) => {
          await tx`UPDATE blocks SET text = ${s.text}, headline = ${s.headline}, ai_description = ${description},
              outline = ${outline ? tx.json(outline as never) : null}, updated_at = now()
            WHERE id = ${r.id}`;
          const v = await tx`UPDATE ab_version_shots SET text = ${s.text} WHERE block_id = ${r.id} AND text IS DISTINCT FROM ${s.text}`.catch((e: { code?: string }) => {
            if (e.code === "42P01") return { count: 0 }; // before migration 0033
            throw e;
          });
          versions += v.count;
        });
        changed += 1;
      }
    }
    if (write && changed) {
      await sql`REFRESH MATERIALIZED VIEW CONCURRENTLY search_terms`.catch((e: { code?: string }) => { if (e.code !== "42P01") throw e; });
    }

    const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "-");
    console.log(`${total} blocks read. People sections (reviews, testimonials, customer galleries):\n`);
    console.log(`  ${"type".padEnd(16)} ${"blocks".padStart(7)} ${"notes".padStart(6)} ${"text".padStart(6)} ${"name".padStart(6)} ${"handle".padStart(7)} ${"sensitive".padStart(9)} ${"verified".padStart(8)} ${"photos".padStart(7)}`);
    for (const [kind, t] of tallies) {
      const raw = t.blocks - t.notes;
      console.log(`  ${kind.padEnd(16)} ${String(t.blocks).padStart(7)} ${String(t.notes).padStart(6)} ${pct(t.withText, raw).padStart(6)} ${pct(t.name, raw).padStart(6)} ${pct(t.handle, raw).padStart(7)} ${pct(t.sensitive, raw).padStart(9)} ${pct(t.verified, raw).padStart(8)} ${pct(t.photos, raw).padStart(7)}`);
    }
    console.log(`\n  notes: already a layout note. Shares are of the rest, from text signs only ("Jane D.", @handle, health or body words,`);
    console.log(`  "verified buyer", more than one image). Faces and children are only found by eye: --sample FILE.`);
    if (sampleFile) {
      const lines = ["type,block_id,store,image"];
      for (const [kind, list] of picks) for (const p of list) lines.push([kind, p.id, p.host, p.image ?? ""].map((x) => `"${String(x).replace(/"/g, '""')}"`).join(","));
      await writeFile(resolve(sampleFile), lines.join("\n") + "\n");
      console.log(`\nWrote ${lines.length - 1} blocks to ${sampleFile} for the eye sample (PD-01): mark each for a full name, a face, a handle, a sensitive detail, a child.`);
    }
    console.log(write
      ? `\n${changed} block(s) stored as layout notes${versions ? `, ${versions} A/B version picture text(s)` : ""}. Next: npm run tag-blocks -- run, then npm run embed.`
      : `\nDry run: nothing written. Add --write to store the layout notes.`);
  } finally { await sql.end(); }
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/scrub-people.ts")) await main();
