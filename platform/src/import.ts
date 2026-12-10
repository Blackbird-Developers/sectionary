import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import sharp from "sharp";
import { encode as blurhashEncode } from "blurhash";
import { clipOf, type UploadedClip } from "./clips.js";
import type { Manifest, ManifestAbPage, ManifestAbVersion, ManifestBlock, PageStyles } from "../../web/src/contracts/manifest.js";
import { bucketFor } from "../../web/src/lib/colour.js";
import { blocks, captures, pages, sites, captureDiffs } from "./schema.js";
import { refreshWall } from "./wall.js";
import { addOutcome, flagCapture, NOTHING_DONE, outcomeLine } from "./rule-flags.js";
import { captureRoot } from "../../src/capture-root.js";
import { scrubManifest } from "./people-scrub.js";
import { blockedHosts, readBlocklistFile } from "./blocked-hosts.js";
import { brandOf } from "../../web/src/lib/brand.ts";

try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");

async function manifestsAt(input: string): Promise<string[]> {
  const stat = await import("node:fs/promises").then((fs) => fs.stat(input));
  if (stat.isFile()) return [input];
  const found: string[] = [];
  for (const entry of await readdir(input, { withFileTypes: true })) {
    const path = resolve(input, entry.name);
    if (entry.isDirectory()) found.push(...await manifestsAt(path));
    else if (entry.name === "manifest.json") found.push(path);
  }
  return found.sort();
}

// Page text can carry NUL characters, which Postgres rejects in text and jsonb ("invalid byte sequence ... 0x00").
const withoutNul = (_key: string, value: unknown) => typeof value === "string" ? value.replaceAll("\u0000", "") : value;

function themeFields(theme: Record<string, unknown> | null | undefined) {
  const string = (key: string) => typeof theme?.[key] === "string" ? theme[key] as string : null;
  return { themeName: string("name") ?? string("schema_name"), themeVersion: string("schema_version") };
}

// Generate blurhash from JPEG buffer
async function generateBlurhash(buffer: Buffer): Promise<string> {
  const metadata = await sharp(buffer).metadata();
  const width = metadata.width ?? 100;
  const height = metadata.height ?? 100;

  const resized = await sharp(buffer)
    .resize(100, 100, { fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return blurhashEncode(new Uint8ClampedArray(resized.data), resized.info.width, resized.info.height, 4, 3);
}

// Get image dimensions and blurhash from JPEG
async function getImageMetadata(jpegPath: string): Promise<{ width: number; height: number; blurhash: string } | null> {
  try {
    const buffer = await readFile(jpegPath).catch(() => null);
    if (!buffer) return null;

    const metadata = await sharp(buffer).metadata();
    const blurhash = await generateBlurhash(buffer);
    return {
      width: metadata.width ?? 0,
      height: metadata.height ?? 0,
      blurhash,
    };
  } catch {
    return null;
  }
}

/** A storage key as the app loads it: under S3_PUBLIC_BASE_URL, else root-relative. */
function publicSrc(key: string): string {
  const base = process.env.S3_PUBLIC_BASE_URL?.replace(/\/$/, "");
  return base ? `${base}/${key}` : `/${key}`;
}

function imageKey(manifestPath: string, root: string, file: string | null): string | null {
  if (!file) return null;
  return publicSrc(relative(root, resolve(dirname(manifestPath), file))
    .split(sep)
    .join("/")
    .replace(/\.(jpg|jpeg)$/i, ".webp"));
}

// images.json, written next to the manifest by the image pipeline (src/images.ts):
// what was actually uploaded for each image, including the slices of one taller
// than WebP allows. Without it (pipeline not run yet) keys are derived as before.
type UploadedImage = {
  width: number; height: number; webpKey: string | null; thumbnailKey: string; blurhash: string;
  slices: { index: number; key: string; top: number; width: number; height: number }[];
};
async function uploadedFiles(manifestPath: string): Promise<{ images: Record<string, UploadedImage>; clips: Record<string, UploadedClip> }> {
  try {
    const index = JSON.parse(await readFile(resolve(dirname(manifestPath), "images.json"), "utf8")) as { images: Record<string, UploadedImage>; clips?: Record<string, UploadedClip> };
    return { images: index.images, clips: index.clips ?? {} };
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return { images: {}, clips: {} };
    throw e;
  }
}
const slicesOf = (img: UploadedImage) => img.slices.length
  ? img.slices.map((s) => ({ index: s.index, src: publicSrc(s.key), top: s.top, width: s.width, height: s.height }))
  : null;
/** A viewport as stored on the capture, plus where its screenshot went when the pipeline ran. */
function viewportWithImage<V extends object>(viewport: V | undefined, images: Record<string, UploadedImage>): V | null {
  if (!viewport) return null;
  const img = "file" in viewport && typeof viewport.file === "string" ? images[viewport.file] : undefined;
  if (!img) return viewport;
  return { ...viewport, image: { src: img.webpKey ? publicSrc(img.webpKey) : null, thumbnail: publicSrc(img.thumbnailKey), blurhash: img.blurhash, width: img.width, height: img.height, slices: slicesOf(img) } };
}

function thumbnailKey(imageKey: string | null): string | null {
  if (!imageKey) return null;
  return imageKey.replace(/\.webp$/, "_thumb.webp");
}

async function blockRow(captureId: string, block: ManifestBlock, manifestPath: string, root: string, images: Record<string, UploadedImage>, clips: Record<string, UploadedClip>) {
  const uploaded = block.file ? images[block.file] : undefined;
  if (uploaded) {
    return {
      ...blockFields(captureId, block, clips),
      imageKey: publicSrc(uploaded.webpKey ?? uploaded.slices[0].key), thumbnailKey: publicSrc(uploaded.thumbnailKey),
      blurhash: uploaded.blurhash, imageWidth: uploaded.width, imageHeight: uploaded.height, imageSlices: slicesOf(uploaded),
    };
  }

  let imageWidth: number | null = null;
  let imageHeight: number | null = null;
  let blurhash: string | null = null;

  if (block.file) {
    const jpegPath = resolve(dirname(manifestPath), block.file);
    const meta = await getImageMetadata(jpegPath);
    if (meta) {
      imageWidth = meta.width;
      imageHeight = meta.height;
      blurhash = meta.blurhash;
    }
  }

  const iKey = imageKey(manifestPath, root, block.file);
  const tKey = thumbnailKey(iKey);

  return { ...blockFields(captureId, block, clips), imageKey: iKey, thumbnailKey: tKey, blurhash, imageWidth, imageHeight, imageSlices: null };
}

/** A picture of one version of an A/B test (manifest abVersions): where it went, as blockRow finds a block's picture. */
async function versionPicture(file: string, manifestPath: string, root: string, images: Record<string, UploadedImage>) {
  const uploaded = images[file];
  if (uploaded) {
    return { imageKey: publicSrc(uploaded.webpKey ?? uploaded.slices[0].key), thumbnailKey: publicSrc(uploaded.thumbnailKey), width: uploaded.width, height: uploaded.height, blurhash: uploaded.blurhash };
  }
  const meta = await getImageMetadata(resolve(dirname(manifestPath), file));
  const key = imageKey(manifestPath, root, file)!;
  return { imageKey: key, thumbnailKey: thumbnailKey(key), width: meta?.width ?? null, height: meta?.height ?? null, blurhash: meta?.blurhash ?? null };
}

function blockFields(captureId: string, block: ManifestBlock, clips: Record<string, UploadedClip>) {
  return {
    captureId, ref: block.ref, blockIndex: block.index, viewport: block.viewport, typeHint: block.typeHint,
    parentType: block.parentType, tag: block.tag, elementId: block.id, classes: block.classes,
    top: Math.round(block.top), height: Math.round(block.height), width: Math.round(block.width),
    text: block.text, textLength: block.textLength, headline: block.headline || null,
    buttons: block.buttons, images: block.images, videos: block.videos, background: block.bg,
    style: block.style ?? null, outline: block.outline ?? null,
    motionHint: block.motionHint ?? null, clip: clipOf(block, clips, publicSrc), updatedAt: new Date(),
  };
}

/**
 * The manifest's pageStyles with each palette colour's bucket filled from
 * web/src/lib/colour.ts, so the design data and the wall's colour filter agree
 * (brief section 4.3). Null when the capture was made without --styles.
 */
function pageStylesWithBuckets(styles: Manifest["pageStyles"]): Manifest["pageStyles"] | null {
  if (!styles) return null;
  const fill = (s: PageStyles | undefined): PageStyles | undefined => s && {
    ...s, colour: { ...s.colour, palette: s.colour.palette.map((p) => ({ ...p, bucket: p.bucket ?? bucketFor(p.colour) ?? undefined })) },
  };
  return { ...(styles.desktop && { desktop: fill(styles.desktop) }), ...(styles.mobile && { mobile: fill(styles.mobile) }) };
}

// Detect changes between two sets of blocks
function detectBlockChanges(oldBlocks: ManifestBlock[], newBlocks: ManifestBlock[]): { added: number[]; removed: number[]; changed: number[] } {
  const oldMap = new Map(oldBlocks.map((b) => [b.index, b]));
  const newMap = new Map(newBlocks.map((b) => [b.index, b]));

  const added = Array.from(newMap.keys()).filter((idx) => !oldMap.has(idx));
  const removed = Array.from(oldMap.keys()).filter((idx) => !newMap.has(idx));
  const changed = Array.from(newMap.keys())
    .filter((idx) => oldMap.has(idx))
    .filter((idx) => {
      const old = oldMap.get(idx)!;
      const neu = newMap.get(idx)!;
      return (
        old.text !== neu.text ||
        old.typeHint !== neu.typeHint ||
        old.height !== neu.height ||
        old.top !== neu.top ||
        old.images !== neu.images ||
        old.videos !== neu.videos
      );
    });

  return { added, removed, changed };
}

// npm run import -- <manifests> [--run <label>] [--no-rules] [--rule-hides]
//
// NOTHING IMPORTED HERE GOES LIVE (migration 0026, block-review brief section 8). Every new capture is written
// as 'pending' and waits in /review/incoming until a staff member approves it there (or npm run approve). Until
// then no user sees it: a new page stays invisible, and a recapture of a live page leaves the live capture as it
// is. What the manifest says about the store and the page (platform, theme, apps, titles) is held on the capture
// and written when it goes live; an existing store or page row is not touched here. Reviews of the capture
// before follow to the new one at approval, not here (web/src/server/recapture.ts), and so do the design
// profiles and benchmarks (npm run approve rebuilds them; they read approved captures only).
//   --run <label>  the harvest run these captures belong to, which the incoming screen groups by.
//                  Without it: the minute the import started and the folder's name.
// A manifest for a blocked store (blocked_hosts, migration 0047, or config/blocklist.txt) is refused: a removal
// request may arrive while its capture is in flight. The list is read again for each manifest, so a request made
// during a long import is honoured from the next one on.
// The capture rules (rule-flags.ts) look at every new capture and flag what they suspect; a flag hides nothing.
//   --no-rules     leaves them out
//   --rule-hides   lets the two rules measured to be safe (blank, sliver) hide what they find from the wall instead of
//                  flagging it, and open a retake for a blank block's page. Also on with RULE_HIDES=on in platform/.env.
const input = resolve(process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--run") ?? "fixtures/manifests");
const runAt = process.argv.indexOf("--run");
const withRules = !process.argv.includes("--no-rules");
const ruleHides = process.argv.includes("--rule-hides") || process.env.RULE_HIDES === "on";
const manifestPaths = await manifestsAt(input);
if (!manifestPaths.length) throw new Error(`No manifest.json files found under ${input}`);
// Same root rule as the image pipeline (src/capture-root.ts), so both derive the same keys: they start with the
// store's host even when this is pointed at one store's folder.
const root = captureRoot(input, (await import("node:fs/promises").then((fs) => fs.stat(input))).isDirectory());
const importRun = (runAt >= 0 ? process.argv[runAt + 1] : "")?.trim().slice(0, 120) || `${new Date().toISOString().slice(0, 16).replace("T", " ")} ${basename(input)}`;
const client = postgres(url, { max: 1, prepare: false });
const db = drizzle(client);
let imported = 0;
let blockCount = 0;
let recaptureCount = 0;
let retakesClosed = 0;
let waiting = 0;
let superseded = 0;
const failed: string[] = [];
const refused: string[] = [];
const blocklistFile = await readBlocklistFile();
// Captures wait for approval from migration 0026 on, and this importer writes them that way: it does not run against an older database.
const [{ gate }] = await client`SELECT EXISTS (SELECT 1 FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'captures' AND column_name = 'review_status') AS gate`;
if (!gate) { await client.end(); throw new Error("Migration 0026 (incoming approval) is not applied to this database: run `npm run db:migrate` first."); }
// Reviews exist from migration 0022 on.
const [{ reviews: hasReviews }] = await client`SELECT to_regclass('public.block_reviews') IS NOT NULL AS reviews`;
// Pictures of each version of an A/B test exist from migration 0033 on.
const [{ shots: hasVersionShots }] = await client`SELECT to_regclass('public.ab_version_shots') IS NOT NULL AS shots`;
let versionShots = 0;
let peopleScrubbed = 0;
// Marked parts exist from migration 0025 on.
const [{ regions: hasRegions }] = await client`SELECT EXISTS (SELECT 1 FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'block_reviews' AND column_name = 'regions') AS regions`;
const ruleFlags = NOTHING_DONE();

try {
  for (const manifestPath of manifestPaths) try {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"), withoutNul) as Manifest;
    if ((await blockedHosts(client, blocklistFile))(manifest.site.host)) {
      refused.push(manifest.site.host.toLowerCase());
      console.log(`refused ${manifest.site.host} ${manifest.page.slug}: the store is on the block list`);
      continue;
    }
    // Shoppers' personal data (docs/SHOPPER-DATA.md, PD-02): reviews, testimonials and customer galleries are
    // stored as a structural note, never as what the people in them wrote. Before anything reads the blocks, so
    // the stored rows, the recapture diff and the A/B version pictures all see the same scrubbed text.
    const scrub = scrubManifest(manifest.blocks, manifest.abVersions, manifest.page.type, manifest.site.host.toLowerCase());
    manifest.blocks = scrub.blocks;
    manifest.abVersions = scrub.abVersions;
    peopleScrubbed += scrub.scrubbed;
    const { images, clips } = await uploadedFiles(manifestPath);
    await db.transaction(async (tx) => {
      const tf = themeFields(manifest.site.theme);
      const [site] = await tx.insert(sites).values({
        host: manifest.site.host.toLowerCase(), origin: manifest.site.origin, brand: brandOf(manifest.site.host, [manifest.page.title]),
        title: manifest.page.type === "home" ? manifest.page.title ?? null : null, platform: manifest.site.platform ?? null,
        builder: manifest.site.builder ?? null, theme: manifest.site.theme ?? null, ...tf,
        apps: manifest.site.apps ?? [], currency: manifest.site.currency ?? null, locale: manifest.site.locale ?? null,
      // A store already known keeps every field as it is: this capture's facts wait with it (captures.incoming) and are
      // written when it goes live (apply_capture_facts). The no-op update is only there to return the row's id.
      }).onConflictDoUpdate({ target: sites.host, set: { updatedAt: sql`${sites.updatedAt}` } }).returning({ id: sites.id });

      const [page] = await tx.insert(pages).values({
        siteId: site.id, url: manifest.page.url, type: manifest.page.type, slug: manifest.page.slug,
        title: manifest.page.title ?? null, description: manifest.page.description ?? null, canonical: manifest.page.canonical ?? null,
        ogImage: manifest.page.ogImage ?? null, lang: manifest.page.lang ?? null, h1: manifest.page.h1 ?? null,
      // A page already known is left as it is too, for the same reason.
      }).onConflictDoUpdate({ target: [pages.siteId, pages.url], set: { updatedAt: sql`${pages.updatedAt}` } }).returning({ id: pages.id });

      // What users see of this page now (its live capture), for diff detection: the incoming screen and the time
      // machine compare a recapture with the version it would replace. That is the live capture of the same page under
      // another address too (a locale prefix, a query string: pages.match_key, migration 0045), which approving this
      // capture replaces. Strictly earlier, so replaying the same manifest never diffs a capture against itself. A new page has none.
      const prevCapture = Array.from(await tx.execute(sql`SELECT c.id FROM pages me JOIN pages o ON o.site_id = me.site_id AND o.match_key = me.match_key
          JOIN captures c ON c.id = o.live_capture_id
        WHERE me.id = ${page.id} AND c.captured_at < ${manifest.page.capturedAt}::timestamptz ORDER BY (o.id = me.id) DESC LIMIT 1`)) as { id: string }[];

      // A manifest imported a second time changes nothing a reviewer decided since the first.
      const replay = (await tx.select({ id: captures.id }).from(captures)
        .where(and(eq(captures.pageId, page.id), eq(captures.capturedAt, new Date(manifest.page.capturedAt)))).limit(1)).length > 0;

      const tech = [
        manifest.site.platform && { kind: "platform", name: manifest.site.platform },
        manifest.site.builder && { kind: "builder", name: manifest.site.builder },
        tf.themeName && { kind: "theme", name: tf.themeName, version: tf.themeVersion },
        ...(manifest.site.apps ?? []).map((name) => ({ kind: "app", name })),
      ].filter(Boolean) as { kind: string; name: string; version?: string | null }[];
      // The store and page facts of this capture, held until it goes live (migration 0026, apply_capture_facts). A store's title comes from its home page only.
      const incoming = {
        site: {
          origin: manifest.site.origin, platform: manifest.site.platform ?? null, builder: manifest.site.builder ?? null, theme: manifest.site.theme ?? null,
          themeName: tf.themeName, themeVersion: tf.themeVersion, apps: manifest.site.apps ?? [], currency: manifest.site.currency ?? null, locale: manifest.site.locale ?? null,
          ...(manifest.page.type === "home" ? { title: manifest.page.title ?? null } : {}),
        },
        page: {
          type: manifest.page.type, slug: manifest.page.slug, title: manifest.page.title ?? null, description: manifest.page.description ?? null,
          canonical: manifest.page.canonical ?? null, ogImage: manifest.page.ogImage ?? null, lang: manifest.page.lang ?? null, h1: manifest.page.h1 ?? null,
        },
        tech,
      };

      // New: it waits ('pending', the column's default is spelled out here on purpose). A replay keeps the status and the run it has.
      const [capture] = await tx.insert(captures).values({
        pageId: page.id, capturedAt: new Date(manifest.page.capturedAt),
        desktop: viewportWithImage(manifest.viewports.desktop, images), mobile: viewportWithImage(manifest.viewports.mobile, images),
        pageStyles: pageStylesWithBuckets(manifest.pageStyles), reviewStatus: "pending", importRun, incoming,
        // How the crawler took it (migration 0029); absent from manifests written before the crawler recorded it.
        settings: manifest.capture ?? null,
      }).onConflictDoUpdate({ target: [captures.pageId, captures.capturedAt], set: {
        desktop: viewportWithImage(manifest.viewports.desktop, images), mobile: viewportWithImage(manifest.viewports.mobile, images),
        pageStyles: pageStylesWithBuckets(manifest.pageStyles), settings: manifest.capture ?? null, incoming, updatedAt: new Date(),
      }}).returning({ id: captures.id, reviewStatus: captures.reviewStatus });
      if (capture.reviewStatus === "pending") waiting++;
      // A replay of the capture that is live (the image pipeline ran again, say) may bring corrected facts: they were approved with it.
      if (replay && capture.reviewStatus === "approved") await tx.execute(sql`SELECT apply_capture_facts(${capture.id}::uuid)`);
      // One capture of a page waits at a time: an older one nobody reviewed gives way to this one, under this address or
      // another one of the same page (pages.match_key, migration 0045). Nothing is deleted.
      if (!replay) {
        const gone = await tx.execute(sql`UPDATE captures SET review_status = 'rejected', reviewed_by = 'import', reviewed_at = now(),
            review_note = ${`Superseded before anyone reviewed it: this page was captured again on ${manifest.page.capturedAt.slice(0, 10)}.`}, updated_at = now()
          WHERE page_id IN (SELECT o.id FROM pages me JOIN pages o ON o.site_id = me.site_id AND o.match_key = me.match_key WHERE me.id = ${page.id})
            AND review_status = 'pending' AND captured_at < ${manifest.page.capturedAt}::timestamptz`);
        superseded += gone.count;
      }

      // A page retake a reviewer asked for (migration 0022) is answered by a capture made after it
      // was asked: it closes here, saying so, and the reviewer sees that under "My reviews".
      // One that carries marked parts says so: whoever asked knows to look at them in the new capture.
      // One waiting for a person (its page's retakes did not fix it, migration 0030) is answered the same way: the new
      // capture's decision in Incoming says whether it worked.
      if (hasReviews) {
        const again = `Captured again on ${manifest.page.capturedAt.slice(0, 10)}. The new capture waits in Incoming for approval.`;
        const closed = await tx.execute(sql`UPDATE block_reviews SET status = 'applied', resolved_by = 'import', resolved_at = now(),
            resolution_note = ${hasRegions
              ? sql`${again}::text || CASE jsonb_array_length(regions) WHEN 0 THEN '' WHEN 1 THEN ' One part was marked: check it in the new capture.'
                  ELSE ' ' || jsonb_array_length(regions) || ' parts were marked: check them in the new capture.' END`
              : sql`${again}`}, updated_at = now()
          WHERE action = 'retake' AND status IN ('open', 'needs_person') AND capture_key->>'host' = ${manifest.site.host.toLowerCase()} AND capture_key->>'url' = ${manifest.page.url}
            AND created_at < ${manifest.page.capturedAt}::timestamptz`);
        retakesClosed += closed.count;
      }

      // Insert/update blocks
      for (const block of manifest.blocks) {
        const row = await blockRow(capture.id, block, manifestPath, root, images, clips);
        await tx.insert(blocks).values(row).onConflictDoUpdate({
          target: [blocks.captureId, blocks.viewport, blocks.blockIndex], set: row,
        });
      }

      // Pictures of each version of an A/B test (manifest abVersions, src/ab-versions.ts), on the block they picture. They
      // show exactly when the block's capture shows, and only through the view ab_version_shots_shown, which keeps the
      // tests' display rules (migration 0033). A replay writes them again.
      if (hasVersionShots) {
        await tx.execute(sql`DELETE FROM ab_version_shots WHERE block_id IN (SELECT id FROM blocks WHERE capture_id = ${capture.id})`);
        const host = manifest.site.host.trim().toLowerCase().replace(/^www\./, "");
        for (const v of (manifest.abVersions ?? []) as ManifestAbVersion[]) {
          const block = v.file ? manifest.blocks.find((b) => b.viewport === v.viewport && b.ref === v.ref) : undefined;
          if (!v.file || !block) continue;
          const [row] = await tx.select({ id: blocks.id }).from(blocks)
            .where(and(eq(blocks.captureId, capture.id), eq(blocks.viewport, block.viewport), eq(blocks.blockIndex, block.index))).limit(1);
          if (!row) continue;
          const pic = await versionPicture(v.file, manifestPath, root, images);
          await tx.execute(sql`INSERT INTO ab_version_shots (block_id, host, tool, experiment_tool_id, variation_tool_id, captured, image_key, thumbnail_key, image_width, image_height, blurhash, text)
            VALUES (${row.id}, ${host}, ${v.tool}, ${v.experimentId}, ${v.variationId}, ${v.captured === true}, ${pic.imageKey}, ${pic.thumbnailKey}, ${pic.width}, ${pic.height}, ${pic.blurhash}, ${(v.text ?? "").slice(0, 400)})
            ON CONFLICT (block_id, tool, experiment_tool_id, variation_tool_id) DO NOTHING`);
          versionShots++;
        }
        // Pictures of each version's page, for a test whose versions are other pages (manifest abPages, a redirect, a
        // template or a theme: src/ab-page-versions.ts). Each is the version's first screen, filed on the capture's
        // first block at its width, the top of the page it pictures, so it shows wherever version pictures show and
        // under the same view and rules. `captured` stays false: the capture's own screenshot says nothing of the version.
        for (const p of (manifest.abPages ?? []) as ManifestAbPage[]) {
          if (!p.file) continue;
          const [row] = await tx.select({ id: blocks.id }).from(blocks)
            .where(and(eq(blocks.captureId, capture.id), eq(blocks.viewport, p.viewport))).orderBy(blocks.blockIndex).limit(1);
          if (!row) continue;
          const pic = await versionPicture(p.file, manifestPath, root, images);
          await tx.execute(sql`INSERT INTO ab_version_shots (block_id, host, tool, experiment_tool_id, variation_tool_id, captured, image_key, thumbnail_key, image_width, image_height, blurhash, text)
            VALUES (${row.id}, ${host}, ${p.tool}, ${p.experimentId}, ${p.variationId}, false, ${pic.imageKey}, ${pic.thumbnailKey}, ${pic.width}, ${pic.height}, ${pic.blurhash}, ${(p.title ?? "").slice(0, 400)})
            ON CONFLICT (block_id, tool, experiment_tool_id, variation_tool_id) DO NOTHING`);
          versionShots++;
        }
      }

      // What reviewers decided about the live capture follows its blocks to this one when this one is approved, not
      // here (web/src/server/recapture.ts): until then the live page and its reviews are untouched.
      if (hasReviews && !replay) {
        const [{ newer }] = await tx.execute(sql`SELECT EXISTS (SELECT 1 FROM captures WHERE page_id = ${page.id} AND captured_at > ${manifest.page.capturedAt}::timestamptz) AS newer`) as unknown as { newer: boolean }[];
        // The capture rules (rule-flags.ts): a blank block, a whole page cut as one, an empty strip. Each suspect becomes
        // a flag, which is what puts the capture in the incoming screen's "problems found" pile; nothing is hidden unless
        // this run was asked to let blank and sliver hide (--rule-hides). Cheap, so they run before anyone approves; the
        // tagger and the embeddings, which cost money, read approved captures only.
        if (!newer && withRules) {
          const files = new Map(manifest.blocks.map((b) => [`${b.viewport}:${b.index}`, b.file]));
          const f = await flagCapture(tx, capture.id, async (viewport, index) => {
            const file = files.get(`${viewport}:${index}`);
            return file ? readFile(resolve(dirname(manifestPath), file)).catch(() => null) : null;
          }, { hide: ruleHides });
          addOutcome(ruleFlags, f);
        }
      }

      // Detect recapture and create diff
      if (prevCapture.length > 0) {
        const oldBlocksDesktop = await tx.select().from(blocks)
          .where(and(eq(blocks.captureId, prevCapture[0].id), eq(blocks.viewport, "desktop")));
        const oldBlocksMobile = await tx.select().from(blocks)
          .where(and(eq(blocks.captureId, prevCapture[0].id), eq(blocks.viewport, "mobile")));

        const newBlocksDesktop = manifest.blocks.filter((b) => b.viewport === "desktop");
        const newBlocksMobile = manifest.blocks.filter((b) => b.viewport === "mobile");

        const diffDt = detectBlockChanges(oldBlocksDesktop.map((b) => ({
          index: b.blockIndex,
          text: b.text,
          typeHint: b.typeHint,
          height: b.height,
          top: b.top,
          images: b.images,
          videos: b.videos,
        } as any)), newBlocksDesktop.map((b) => ({
          index: b.index,
          text: b.text,
          typeHint: b.typeHint,
          height: b.height,
          top: b.top,
          images: b.images,
          videos: b.videos,
        } as any)));

        const diffMb = detectBlockChanges(oldBlocksMobile.map((b) => ({
          index: b.blockIndex,
          text: b.text,
          typeHint: b.typeHint,
          height: b.height,
          top: b.top,
          images: b.images,
          videos: b.videos,
        } as any)), newBlocksMobile.map((b) => ({
          index: b.index,
          text: b.text,
          typeHint: b.typeHint,
          height: b.height,
          top: b.top,
          images: b.images,
          videos: b.videos,
        } as any)));

        const addedCount = new Set([...diffDt.added, ...diffMb.added]).size;
        const removedCount = new Set([...diffDt.removed, ...diffMb.removed]).size;
        const changedCount = new Set([...diffDt.changed, ...diffMb.changed]).size;

        if (addedCount > 0 || removedCount > 0 || changedCount > 0) {
          await tx.insert(captureDiffs).values({
            pageId: page.id,
            fromCaptureId: prevCapture[0].id,
            toCaptureId: capture.id,
            addedBlockCount: addedCount,
            removedBlockCount: removedCount,
            changedBlockCount: changedCount,
            summary: { desktop: diffDt, mobile: diffMb },
          });
          recaptureCount++;
          console.log(`  recapture diff: +${addedCount} -${removedCount} ~${changedCount}`);
        }
      }

    });
    imported++;
    blockCount += manifest.blocks.length;
    console.log(`imported ${manifest.site.host} ${manifest.page.slug} (${manifest.blocks.length} blocks)`);
  } catch (e) {
    // Each manifest is its own transaction, so one bad store doesn't stop the other 967.
    failed.push(manifestPath);
    console.error(`FAILED ${relative(root, manifestPath)}: ${(e as { cause?: Error }).cause?.message ?? (e as Error).message}`);
  }
  console.log(`Done: ${imported} manifests, ${blockCount} blocks${versionShots ? `, ${versionShots} pictures of A/B test versions` : ""}, ${recaptureCount} recaptures with diffs${retakesClosed ? `, ${retakesClosed} page retakes answered` : ""}${superseded ? `, ${superseded} older waiting capture(s) superseded` : ""}${outcomeLine(ruleFlags) ? `, ${outcomeLine(ruleFlags)}` : ""}${peopleScrubbed ? `, ${peopleScrubbed} review or customer block(s) stored as a layout note` : ""}${refused.length ? `, ${refused.length} refused for blocked store(s) ${[...new Set(refused)].join(", ")}` : ""}${failed.length ? `, ${failed.length} failed` : ""}`);
  if (failed.length) process.exitCode = 1;
  // Typo tolerance corrects query words against the corpus vocabulary, so keep it current.
  // Skipped before migration 0004 (no view yet); new blocks still need `npm run embed`.
  await client`REFRESH MATERIALIZED VIEW CONCURRENTLY search_terms`.then(
    () => console.log("Refreshed search_terms."),
    (e: { code?: string }) => { if (e.code !== "42P01") throw e; },
  );
  // A replay may have rewritten blocks of a live capture: the wall's set is rebuilt if anything it reads changed (migration 0018).
  await refreshWall(client);
  // Design profiles and benchmarks (L3, L4) read approved captures only, so there is nothing to rebuild here: they
  // are rebuilt when captures are approved (npm run approve, or the app after an approval in /review/incoming).
  const [{ pile }] = await client`SELECT count(*)::int AS pile FROM captures WHERE review_status = 'pending'`;
  console.log(waiting
    ? `${waiting} capture(s) of run "${importRun}" wait for approval: nothing of them is shown until a staff member approves them in /review/incoming (or \`npm run approve\`). ${pile} waiting in all.`
    : `Nothing new waits for approval (${pile} waiting in all).`);
} finally { await client.end(); }
