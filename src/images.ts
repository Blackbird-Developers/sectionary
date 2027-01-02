// Image pipeline core (SEC-9): JPEG screenshots -> WebP (full or sliced) + thumbnail + blurhash -> object storage.
//
// No environment, no network: storage is passed in, so tests run it against
// an in-memory store. The CLI is src/image-pipeline.ts.
//
// WebP cannot encode an image taller or wider than 16,383 px, and a full-page
// screenshot of a long store page is often 20,000-60,000 px tall. Such an image
// is cut into horizontal slices, top to bottom, each at most `sliceHeight` tall
// (8,192 by default), so the whole page is kept:
//
//   myzoobox.com/home/desktop.jpg (1440 x 30000)
//     -> myzoobox.com/home/desktop_s000.webp  rows     0-8191
//        myzoobox.com/home/desktop_s001.webp  rows  8192-16383
//        myzoobox.com/home/desktop_s002.webp  rows 16384-24575
//        myzoobox.com/home/desktop_s003.webp  rows 24576-29999
//        myzoobox.com/home/desktop_thumb.webp
//
// An image that fits is one `<base>.webp`, as before. An image wider than
// 16,383 px (never seen from the crawler, whose viewports are 1440 and 390) is
// scaled down to that width first and the record says so (`scale`).
//
// Keys are the image's path under the capture root with the extension swapped,
// in a folder of the capture's own named after its page.capturedAt:
//
//   zwift.com/home/blocks/d-02-hero.jpg (captured 2026-12-08T10:52:50.406Z)
//     -> zwift.com/home/20261208T105250406Z/blocks/d-02-hero.webp
//
// Before that folder every capture of a page shared one set of keys, so a retake
// overwrote the pictures of the capture users were seeing before anyone approved
// it, the old capture's blocks showed the new pictures (Incoming's side by side
// compared a page with itself), and browsers and the CDN kept the old file for a
// day (max-age=86400) after the retake was approved. Uploading the same capture
// again writes the same keys. A manifest without page.capturedAt keeps the old keys,
// which are also what platform/src/import.ts derives when there is no images.json.
// Each page also gets an `images.json` (next to its manifest and uploaded beside
// the images) listing every image, its slices in order and their offsets, which
// is what a consumer needs to stack the slices back into the page.

import { dirname, relative, resolve, sep } from "node:path";
import { readFile, stat, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { encode as blurhashEncode } from "blurhash";
import type { Manifest } from "../web/src/contracts/manifest.js";
import { boxWithin, focusOf, type Box } from "./ab-focus.js";

/** Largest width or height WebP can encode. */
export const WEBP_MAX_DIMENSION = 16383;
export const DEFAULT_SLICE_HEIGHT = 8192;
export const THUMB_WIDTH = 600;
/** A thumbnail of a tall image shows its top, cropped at this height. */
export const THUMB_MAX_HEIGHT = 1200;
const FULL_QUALITY = 80;
const THUMB_QUALITY = 75;
// A 1440 x 60,000 page is 86 MP; sharp's default guard is 268 MP. Lift it, the inputs are our own screenshots.
const SHARP_INPUT = { limitInputPixels: false } as const;

export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
}

export interface Slice {
  index: number;
  key: string;
  /** Offset of the slice's first row in the (scaled) image. */
  top: number;
  width: number;
  height: number;
  bytes: number;
}

export interface ImageRecord {
  /** The source file, relative to the capture root. */
  source: string;
  /** Source dimensions. */
  width: number;
  height: number;
  /** Below 1 when the source was wider than WebP allows and was scaled down first. */
  scale: number;
  /** The single full-size WebP, or null when the image was sliced. */
  webpKey: string | null;
  /** Empty unless sliced; ordered top to bottom, contiguous, covering the whole image. */
  slices: Slice[];
  thumbnailKey: string;
  thumbnailWidth: number;
  thumbnailHeight: number;
  /** Blurhash of the thumbnail, the placeholder shown until it loads. */
  blurhash: string;
  /** Bytes of every full-size WebP (one file or all slices). */
  bytes: number;
  thumbnailBytes: number;
  /**
   * The part of the source the thumbnail shows, in the source's pixels, when it is not the picture from its top: a
   * version of an A/B test, cut to where the versions differ (src/ab-focus.ts). Absent otherwise.
   */
  thumbnailOf?: Box;
}

/** A block's clip (block.clip.file, an MP4 next to the block's still), uploaded as it is. */
export interface ClipUpload {
  /** The source file, relative to the capture root. */
  source: string;
  /** The MP4's key: the source path in its capture's folder (e.g. "shop.com/home/20261208T105250406Z/blocks/d-02-hero.mp4"). */
  key: string;
  bytes: number;
}

export interface PageImages {
  version: 1;
  sliceHeight: number;
  /** Keyed by the manifest's own file reference (e.g. "blocks/d-00-hero.jpg", "desktop.jpg"). */
  images: Record<string, ImageRecord>;
  /** Keyed by the block's clip.file (e.g. "blocks/d-02-hero.mp4"); absent when the page has no clips. */
  clips?: Record<string, ClipUpload>;
}

export type Stage = "read" | "convert" | "upload" | "manifest";
export interface Failure { file: string; stage: Stage; key?: string; error: string }

export interface Audit {
  startedAt: string;
  finishedAt: string;
  sliceHeight: number;
  manifests: { total: number; ok: number; failed: number };
  images: { total: number; ok: number; failed: number; sliced: number; slices: number };
  uploads: { total: number; ok: number; failed: number; bytes: number };
  clips: { total: number; ok: number; failed: number };
  failures: Failure[];
}

/** Row ranges for an image `height` tall: one range if it fits, else consecutive ranges of at most `sliceHeight`. */
export function planSlices(height: number, sliceHeight = DEFAULT_SLICE_HEIGHT): { top: number; height: number }[] {
  if (!Number.isInteger(height) || height <= 0) throw new Error(`Bad image height ${height}`);
  if (!Number.isInteger(sliceHeight) || sliceHeight < 1 || sliceHeight > WEBP_MAX_DIMENSION) {
    throw new Error(`Slice height must be 1-${WEBP_MAX_DIMENSION}, got ${sliceHeight}`);
  }
  if (height <= WEBP_MAX_DIMENSION) return [{ top: 0, height }];
  const out: { top: number; height: number }[] = [];
  for (let top = 0; top < height; top += sliceHeight) out.push({ top, height: Math.min(sliceHeight, height - top) });
  return out;
}

/** "myzoobox.com/home/blocks/d-00-hero.jpg" -> "myzoobox.com/home/blocks/d-00-hero". */
export function baseKey(source: string): string {
  return source.split(sep).join("/").replace(/^\/+/, "").replace(/\.(jpe?g|png|webp)$/i, "");
}
/**
 * The folder a capture's files go in, from its manifest's page.capturedAt: "2026-12-08T10:52:50.406Z" ->
 * "20261208T105250406Z". Null when there is no usable time, and the page's files keep their old keys.
 */
export function captureFolder(capturedAt: unknown): string | null {
  if (typeof capturedAt !== "string") return null;
  const at = Date.parse(capturedAt);
  return Number.isFinite(at) ? new Date(at).toISOString().replace(/[-:.]/g, "") : null;
}
export const webpKeyOf = (base: string) => `${base}.webp`;
export const thumbnailKeyOf = (base: string) => `${base}_thumb.webp`;
export const sliceKeyOf = (base: string, index: number) => `${base}_s${String(index).padStart(3, "0")}.webp`;

export interface Encoded {
  record: ImageRecord;
  files: { key: string; body: Buffer; contentType: string }[];
}

/**
 * Everything one source image becomes. Pure: nothing is written or uploaded. `keySource` is the path its keys
 * are made from (the source in its capture's folder, see captureFolder); by default the source itself.
 */
export async function encodeImage(input: Buffer, source: string, sliceHeight = DEFAULT_SLICE_HEIGHT, keySource = source, focus: Box | null = null): Promise<Encoded> {
  const meta = await sharp(input, SHARP_INPUT).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) throw new Error("Image has no dimensions");

  // Too wide for WebP: scale down to the limit. Everything below works on `working`.
  let working = input;
  let w = width;
  let h = height;
  let scale = 1;
  if (width > WEBP_MAX_DIMENSION) {
    scale = WEBP_MAX_DIMENSION / width;
    w = WEBP_MAX_DIMENSION;
    h = Math.max(1, Math.round(height * scale));
    working = await sharp(input, SHARP_INPUT).resize(w, h, { fit: "fill" }).png().toBuffer();
  }

  const base = baseKey(keySource);
  const files: Encoded["files"] = [];
  const plan = planSlices(h, sliceHeight);
  const slices: Slice[] = [];
  let bytes = 0;
  if (plan.length === 1) {
    const body = await sharp(working, SHARP_INPUT).webp({ quality: FULL_QUALITY }).toBuffer();
    files.push({ key: webpKeyOf(base), body, contentType: "image/webp" });
    bytes = body.length;
  } else {
    for (const [index, range] of plan.entries()) {
      const body = await sharp(working, SHARP_INPUT)
        .extract({ left: 0, top: range.top, width: w, height: range.height })
        .webp({ quality: FULL_QUALITY })
        .toBuffer();
      const key = sliceKeyOf(base, index);
      files.push({ key, body, contentType: "image/webp" });
      slices.push({ index, key, top: range.top, width: w, height: range.height, bytes: body.length });
      bytes += body.length;
    }
  }

  // Thumbnail: 600 wide (never enlarged), the top of the image when it would be taller than 1200. With `focus`
  // (the part of a test's versions that differs, in the source's pixels), that part of the image instead.
  const part = focus ? boxWithin({ left: Math.round(focus.left * scale), top: Math.round(focus.top * scale), width: Math.round(focus.width * scale), height: Math.round(focus.height * scale) }, { width: w, height: h }) : null;
  const from = part ?? { left: 0, top: 0, width: w, height: h };
  const thumbWidth = Math.min(THUMB_WIDTH, from.width);
  const fullThumbHeight = Math.max(1, Math.round((from.height * thumbWidth) / from.width));
  const thumbHeight = Math.min(fullThumbHeight, THUMB_MAX_HEIGHT);
  const sourceRows = Math.min(from.height, Math.ceil((thumbHeight * from.width) / thumbWidth));
  const thumb = await sharp(working, SHARP_INPUT)
    .extract({ left: from.left, top: from.top, width: from.width, height: sourceRows })
    .resize(thumbWidth, thumbHeight, { fit: "fill" })
    .webp({ quality: THUMB_QUALITY })
    .toBuffer();
  files.push({ key: thumbnailKeyOf(base), body: thumb, contentType: "image/webp" });

  return {
    record: {
      source: source.split(sep).join("/"),
      width, height, scale,
      webpKey: plan.length === 1 ? webpKeyOf(base) : null,
      slices,
      thumbnailKey: thumbnailKeyOf(base),
      thumbnailWidth: thumbWidth,
      thumbnailHeight: thumbHeight,
      blurhash: await blurhashOf(thumb),
      bytes,
      thumbnailBytes: thumb.length,
      ...(part && focus ? { thumbnailOf: focus } : {}),
    },
    files,
  };
}

/** Deterministic 4x3 blurhash from a 32x32 sample. */
export async function blurhashOf(image: Buffer): Promise<string> {
  const { data, info } = await sharp(image, SHARP_INPUT).resize(32, 32, { fit: "fill" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return blurhashEncode(new Uint8ClampedArray(data), info.width, info.height, 4, 3);
}

export function emptyAudit(sliceHeight: number): Audit {
  return {
    startedAt: new Date().toISOString(), finishedAt: "", sliceHeight,
    manifests: { total: 0, ok: 0, failed: 0 },
    images: { total: 0, ok: 0, failed: 0, sliced: 0, slices: 0 },
    uploads: { total: 0, ok: 0, failed: 0, bytes: 0 },
    clips: { total: 0, ok: 0, failed: 0 },
    failures: [],
  };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * What a page's manifest names for upload: its pictures (viewport screenshots, block pictures, pictures of A/B test
 * versions and of A/B test versions' pages) and its blocks' clips.
 */
export function filesOf(manifest: Manifest): { pictures: string[]; clips: string[] } {
  return {
    pictures: [
      ...(["desktop", "mobile"] as const).map((vp) => manifest.viewports[vp]).flatMap((v) => (v && "file" in v && v.file ? [v.file] : [])),
      ...manifest.blocks.flatMap((b) => (b.file ? [b.file] : [])),
      // Pictures of each version of an A/B test (src/ab-versions.ts), encoded and keyed like the block pictures.
      ...(manifest.abVersions ?? []).flatMap((v) => (v.file ? [v.file] : [])),
      // The first screen of each version's page, for a test whose versions are other pages (src/ab-page-versions.ts).
      ...(manifest.abPages ?? []).flatMap((v) => (v.file ? [v.file] : [])),
    ],
    clips: manifest.blocks.flatMap((b) => (b.clip?.file ? [b.clip.file] : [])),
  };
}

/**
 * Where the versions of each A/B test differ on each block they were pictured on (src/ab-focus.ts), by picture file:
 * the part every version's small picture is cut to, the same for all versions of one test on one block at one width.
 * A test with one picture of a block, or whose pictures look the same or differ nearly everywhere, has none. Pictures
 * of whole pages (abPages: a redirect, another template or theme) are other pages, and stay whole.
 */
export async function versionFocus(manifest: Manifest, read: (file: string) => Promise<Buffer>): Promise<Map<string, Box>> {
  const groups = new Map<string, string[]>();
  for (const v of manifest.abVersions ?? []) {
    if (!v.file) continue;
    const key = [v.tool, v.experimentId, v.viewport, v.ref].join("\n");
    const files = groups.get(key) ?? [];
    if (!files.includes(v.file)) files.push(v.file);
    groups.set(key, files);
  }
  const out = new Map<string, Box>();
  for (const files of groups.values()) {
    if (files.length < 2) continue;
    try {
      const box = await focusOf(await Promise.all(files.map(read)));
      // A picture in two tests keeps the first test's part.
      if (box) for (const f of files) if (!out.has(f)) out.set(f, box);
    } catch {
      // Unreadable here: the loop below reports the file, and its small picture is made as any other.
    }
  }
  return out;
}

/**
 * One manifest: every viewport screenshot and block image, encoded and uploaded,
 * then images.json written next to the manifest and uploaded beside the images.
 * An image counts as done only when every one of its files uploaded. Failures
 * are recorded in the audit and never stop the other images.
 */
export async function processManifest(manifestPath: string, root: string, storage: Storage, audit: Audit, sliceHeight = DEFAULT_SLICE_HEIGHT): Promise<PageImages | null> {
  audit.manifests.total += 1;
  const rel = (p: string) => relative(root, p).split(sep).join("/");
  let manifest: Manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
  } catch (e) {
    audit.manifests.failed += 1;
    audit.failures.push({ file: rel(manifestPath), stage: "manifest", error: errorText(e) });
    return null;
  }

  const dir = dirname(manifestPath);
  // Each capture of the page in its own folder, so a new one never overwrites what users see (captureFolder).
  const folder = captureFolder(manifest.page?.capturedAt);
  const keySourceOf = (path: string) => (folder ? `${rel(dir)}/${folder}/${relative(dir, path).split(sep).join("/")}` : rel(path));
  const { pictures, clips } = filesOf(manifest);
  const focus = await versionFocus(manifest, (file) => readFile(resolve(dir, file)));
  const page: PageImages = { version: 1, sliceHeight, images: {} };
  let failedHere = 0;

  for (const ref of [...new Set(pictures)]) {
    audit.images.total += 1;
    const path = resolve(dir, ref);
    const source = rel(path);
    let encoded: Encoded;
    try {
      const input = await readFile(path).catch((e) => { throw Object.assign(new Error(errorText(e)), { stage: "read" as const }); });
      encoded = await encodeImage(input, source, sliceHeight, keySourceOf(path), focus.get(ref) ?? null);
    } catch (e) {
      audit.images.failed += 1;
      failedHere += 1;
      audit.failures.push({ file: source, stage: (e as { stage?: Stage }).stage ?? "convert", error: errorText(e) });
      continue;
    }

    let uploaded = true;
    for (const f of encoded.files) {
      audit.uploads.total += 1;
      try {
        await storage.put(f.key, f.body, f.contentType);
        audit.uploads.ok += 1;
        audit.uploads.bytes += f.body.length;
      } catch (e) {
        uploaded = false;
        audit.uploads.failed += 1;
        audit.failures.push({ file: source, stage: "upload", key: f.key, error: errorText(e) });
      }
    }
    if (!uploaded) {
      audit.images.failed += 1;
      failedHere += 1;
      continue;
    }
    audit.images.ok += 1;
    if (encoded.record.slices.length) {
      audit.images.sliced += 1;
      audit.images.slices += encoded.record.slices.length;
    }
    page.images[ref] = encoded.record;
  }

  // Clips: each block's MP4 goes up as it is, under its own path, and is listed under `clips` so the importer can
  // point the block at its recording. A clip that will not read or upload is left out of the index.
  for (const file of clips) {
    audit.clips.total += 1;
    const path = resolve(dir, file);
    const key = baseKey(keySourceOf(path));
    let clip: Buffer;
    try {
      clip = await readFile(path);
    } catch (e) {
      audit.clips.failed += 1;
      failedHere += 1;
      audit.failures.push({ file: rel(path), stage: "read", error: errorText(e) });
      continue;
    }
    audit.uploads.total += 1;
    try {
      await storage.put(key, clip, "video/mp4");
      audit.uploads.ok += 1;
      audit.uploads.bytes += clip.length;
      audit.clips.ok += 1;
      (page.clips ??= {})[file] = { source: rel(path), key, bytes: clip.length };
    } catch (e) {
      audit.uploads.failed += 1;
      audit.clips.failed += 1;
      failedHere += 1;
      audit.failures.push({ file: rel(path), stage: "upload", key, error: errorText(e) });
    }
  }

  // The index lists only what made it to storage, so a consumer never points at a missing object.
  const body = Buffer.from(JSON.stringify(page, null, 2) + "\n");
  await writeFile(resolve(dir, "images.json"), body);
  const indexKey = `${rel(dir)}/images.json`;
  audit.uploads.total += 1;
  try {
    await storage.put(indexKey, body, "application/json");
    audit.uploads.ok += 1;
    audit.uploads.bytes += body.length;
  } catch (e) {
    failedHere += 1;
    audit.uploads.failed += 1;
    audit.failures.push({ file: rel(manifestPath), stage: "upload", key: indexKey, error: errorText(e) });
  }

  if (failedHere) audit.manifests.failed += 1;
  else audit.manifests.ok += 1;
  return page;
}

/**
 * Whether a page is done, so src/image-pipeline.ts can skip it: its images.json is at least as new as its manifest
 * (a recapture or a retake writes the manifest again) and lists every picture and clip the manifest names. A run
 * that failed on one still writes images.json, without it, so that page is done again.
 */
export function alreadyProcessed(manifest: Manifest, manifestMtimeMs: number, index: PageImages, indexMtimeMs: number): boolean {
  if (indexMtimeMs < manifestMtimeMs) return false;
  const { pictures, clips } = filesOf(manifest);
  return pictures.every((ref) => Object.hasOwn(index.images ?? {}, ref)) && clips.every((file) => Object.hasOwn(index.clips ?? {}, file));
}

/** alreadyProcessed for the page whose manifest is at `manifestPath`, from its files: false when it has no images.json or a file will not read. */
export async function alreadyProcessedAt(manifestPath: string): Promise<boolean> {
  const indexPath = resolve(dirname(manifestPath), "images.json");
  try {
    const [manifestStat, indexStat] = await Promise.all([stat(manifestPath), stat(indexPath)]);
    const [manifest, index] = await Promise.all([readFile(manifestPath, "utf8"), readFile(indexPath, "utf8")]);
    return alreadyProcessed(JSON.parse(manifest) as Manifest, manifestStat.mtimeMs, JSON.parse(index) as PageImages, indexStat.mtimeMs);
  } catch {
    return false; // no images.json yet, or a file that will not read: processManifest does the page, and reports a bad manifest
  }
}
