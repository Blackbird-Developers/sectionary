// npm test   (node:test via tsx)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import {
  DEFAULT_SLICE_HEIGHT, THUMB_MAX_HEIGHT, WEBP_MAX_DIMENSION,
  alreadyProcessed, alreadyProcessedAt, captureFolder, emptyAudit, encodeImage, filesOf, planSlices, processManifest,
  type ClipUpload, type ImageRecord, type PageImages, type Storage,
} from "./images.js";
import type { Manifest } from "../web/src/contracts/manifest.js";

/** A JPEG `width` x `height`, each horizontal band of `band` rows one solid colour from `colours`, in order. */
async function bandedJpeg(width: number, height: number, band: number, colours: [number, number, number][]): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const [r, g, b] = colours[Math.min(colours.length - 1, Math.floor(y / band))];
    for (let x = 0; x < width; x++) raw.set([r, g, b], (y * width + x) * 3);
  }
  return sharp(raw, { raw: { width, height, channels: 3 }, limitInputPixels: false }).jpeg({ quality: 90 }).toBuffer();
}
const plainJpeg = (width: number, height: number) => bandedJpeg(width, height, height, [[200, 120, 40]]);

async function dims(webp: Buffer) {
  const m = await sharp(webp, { limitInputPixels: false }).metadata();
  return { format: m.format, width: m.width!, height: m.height! };
}
async function meanColour(webp: Buffer): Promise<[number, number, number]> {
  const { channels } = await sharp(webp, { limitInputPixels: false }).stats();
  return [channels[0].mean, channels[1].mean, channels[2].mean];
}

const RED: [number, number, number] = [230, 20, 20];
const GREEN: [number, number, number] = [20, 230, 20];
const BLUE: [number, number, number] = [20, 20, 230];

test("planSlices keeps an image that fits whole", () => {
  assert.deepEqual(planSlices(800), [{ top: 0, height: 800 }]);
  assert.deepEqual(planSlices(WEBP_MAX_DIMENSION), [{ top: 0, height: WEBP_MAX_DIMENSION }]);
});

test("planSlices cuts a tall image into contiguous slices within the WebP limit", () => {
  assert.deepEqual(planSlices(WEBP_MAX_DIMENSION + 1), [{ top: 0, height: 8192 }, { top: 8192, height: 8192 }]);
  for (const height of [20000, 30000, 61234]) {
    const slices = planSlices(height);
    assert.equal(slices[0].top, 0);
    slices.forEach((s, i) => {
      assert.ok(s.height > 0 && s.height <= WEBP_MAX_DIMENSION);
      if (i) assert.equal(s.top, slices[i - 1].top + slices[i - 1].height);
    });
    const last = slices[slices.length - 1];
    assert.equal(last.top + last.height, height);
  }
  assert.equal(planSlices(30000, 10000).length, 3);
});

test("planSlices rejects slice heights WebP cannot hold", () => {
  assert.throws(() => planSlices(20000, WEBP_MAX_DIMENSION + 1));
  assert.throws(() => planSlices(20000, 0));
  assert.throws(() => planSlices(0));
});

test("a normal image becomes one WebP, a 600px thumbnail and a blurhash", async () => {
  const { record, files } = await encodeImage(await plainJpeg(1440, 800), "shop.com/home/blocks/d-00-hero.jpg");
  assert.equal(record.webpKey, "shop.com/home/blocks/d-00-hero.webp");
  assert.equal(record.thumbnailKey, "shop.com/home/blocks/d-00-hero_thumb.webp");
  assert.deepEqual(record.slices, []);
  assert.equal(record.scale, 1);
  assert.deepEqual([record.width, record.height], [1440, 800]);
  assert.deepEqual(files.map((f) => f.key), [record.webpKey, record.thumbnailKey]);
  assert.deepEqual(await dims(files[0].body), { format: "webp", width: 1440, height: 800 });
  assert.deepEqual(await dims(files[1].body), { format: "webp", width: 600, height: 333 });
  assert.deepEqual([record.thumbnailWidth, record.thumbnailHeight], [600, 333]);
  assert.match(record.blurhash, /^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{28}$/); // 4x3 components
});

test("a page taller than WebP allows is sliced in order and nothing is lost", async () => {
  const height = 2 * DEFAULT_SLICE_HEIGHT + 3000; // 19,384 px: WebP cannot hold it whole
  const jpeg = await bandedJpeg(48, height, DEFAULT_SLICE_HEIGHT, [RED, GREEN, BLUE]);
  const { record, files } = await encodeImage(jpeg, "shop.com/home/desktop.jpg");

  assert.equal(record.webpKey, null);
  assert.deepEqual(record.slices.map((s) => [s.index, s.key, s.top, s.height]), [
    [0, "shop.com/home/desktop_s000.webp", 0, 8192],
    [1, "shop.com/home/desktop_s001.webp", 8192, 8192],
    [2, "shop.com/home/desktop_s002.webp", 16384, 3000],
  ]);
  const byKey = new Map(files.map((f) => [f.key, f.body]));
  const expected = [RED, GREEN, BLUE];
  for (const slice of record.slices) {
    const body = byKey.get(slice.key)!;
    const d = await dims(body);
    assert.deepEqual(d, { format: "webp", width: 48, height: slice.height });
    assert.ok(d.height <= WEBP_MAX_DIMENSION);
    assert.equal(slice.bytes, body.length);
    // Each slice carries its own band: the order is the page's order.
    const mean = await meanColour(body);
    expected[slice.index].forEach((c, i) => assert.ok(Math.abs(mean[i] - c) < 25, `slice ${slice.index} channel ${i}: ${mean[i]} vs ${c}`));
  }
  assert.equal(record.bytes, record.slices.reduce((sum, s) => sum + s.bytes, 0));

  // The thumbnail is the top of the page (red), cropped at the maximum height.
  const thumb = byKey.get(record.thumbnailKey)!;
  assert.deepEqual(await dims(thumb), { format: "webp", width: 48, height: THUMB_MAX_HEIGHT });
  assert.ok((await meanColour(thumb))[0] > 200);
});

test("a full-page desktop screenshot over 16,383px encodes", async () => {
  const { record, files } = await encodeImage(await plainJpeg(1440, 17000), "shop.com/product-x/desktop.jpg");
  assert.equal(record.slices.length, 3);
  for (const f of files) {
    const d = await dims(f.body);
    assert.ok(d.width <= WEBP_MAX_DIMENSION && d.height <= WEBP_MAX_DIMENSION, f.key);
  }
  assert.deepEqual([record.thumbnailWidth, record.thumbnailHeight], [600, THUMB_MAX_HEIGHT]);
});

test("an image wider than WebP allows is scaled to the limit", async () => {
  const { record, files } = await encodeImage(await plainJpeg(WEBP_MAX_DIMENSION + 617, 40), "x/wide.jpg");
  assert.ok(record.scale < 1);
  assert.equal(record.width, WEBP_MAX_DIMENSION + 617);
  assert.equal((await dims(files[0].body)).width, WEBP_MAX_DIMENSION);
});

test("keys and blurhash are stable across runs", async () => {
  const jpeg = await bandedJpeg(64, 18000, 9000, [RED, BLUE]);
  const a = await encodeImage(jpeg, "a.com/home/mobile.jpg");
  const b = await encodeImage(jpeg, "a.com/home/mobile.jpg");
  assert.deepEqual(a.record, b.record);
  assert.deepEqual(a.files.map((f) => f.key), b.files.map((f) => f.key));
  assert.deepEqual(a.files.map((f) => f.key), ["a.com/home/mobile_s000.webp", "a.com/home/mobile_s001.webp", "a.com/home/mobile_s002.webp", "a.com/home/mobile_thumb.webp"]);
});

/** A capture directory like the crawler writes, with a manifest that names the given files. */
async function captureDir(files: Record<string, Buffer | string>, blockFiles: string[], desktop: string | null) {
  const root = await mkdtemp(join(tmpdir(), "sectionary-images-"));
  const page = join(root, "shop.com", "home");
  await mkdir(join(page, "blocks"), { recursive: true });
  for (const [name, body] of Object.entries(files)) await writeFile(join(page, name), body);
  const manifest = {
    site: { host: "shop.com" }, page: { slug: "home" },
    viewports: { desktop: desktop ? { file: desktop, width: 1440, fullHeight: 0, strategy: "full", status: 200, ms: 1 } : undefined },
    blocks: blockFiles.map((file, index) => ({ index, file })),
  };
  await writeFile(join(page, "manifest.json"), JSON.stringify(manifest));
  return { root, manifestPath: join(page, "manifest.json"), page };
}

function memoryStorage(failKeys: (key: string) => boolean = () => false) {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const storage: Storage = {
    async put(key, body, contentType) {
      if (failKeys(key)) throw new Error("503 SlowDown");
      objects.set(key, { body, contentType });
    },
  };
  return { storage, objects };
}

test("a page uploads every asset and an images.json consumers can rebuild it from", async () => {
  const { root, manifestPath, page } = await captureDir({
    "desktop.jpg": await bandedJpeg(32, 20000, 8192, [RED, GREEN, BLUE]),
    "blocks/d-00-hero.jpg": await plainJpeg(1440, 600),
  }, ["blocks/d-00-hero.jpg"], "desktop.jpg");
  const { storage, objects } = memoryStorage();
  const audit = emptyAudit(DEFAULT_SLICE_HEIGHT);

  const result = await processManifest(manifestPath, root, storage, audit);
  assert.ok(result);
  assert.deepEqual(audit.failures, []);
  assert.deepEqual(audit.manifests, { total: 1, ok: 1, failed: 0 });
  assert.deepEqual(audit.images, { total: 2, ok: 2, failed: 0, sliced: 1, slices: 3 });
  assert.deepEqual([...objects.keys()].sort(), [
    "shop.com/home/blocks/d-00-hero.webp", "shop.com/home/blocks/d-00-hero_thumb.webp",
    "shop.com/home/desktop_s000.webp", "shop.com/home/desktop_s001.webp", "shop.com/home/desktop_s002.webp",
    "shop.com/home/desktop_thumb.webp", "shop.com/home/images.json",
  ]);
  assert.equal(audit.uploads.ok, 7);

  // The index on disk and in storage is the same, and its slices rebuild the page height in order.
  const local = JSON.parse(await readFile(join(page, "images.json"), "utf8")) as PageImages;
  assert.deepEqual(JSON.parse(objects.get("shop.com/home/images.json")!.body.toString()), local);
  const desktop = local.images["desktop.jpg"];
  assert.equal(desktop.slices.reduce((top, s) => (assert.equal(s.top, top), top + s.height), 0), 20000);
  assert.equal(local.images["blocks/d-00-hero.jpg"].webpKey, "shop.com/home/blocks/d-00-hero.webp");
});

test("each capture of a page uploads into its own folder, so a retake never overwrites the capture users see", async () => {
  const { storage, objects } = memoryStorage();
  const keysOf = async (capturedAt: string) => {
    const { root, manifestPath, page } = await captureDir({ "desktop.jpg": await plainJpeg(400, 900), "blocks/d-02-hero.jpg": await plainJpeg(1440, 600), "blocks/d-02-hero.mp4": Buffer.from("clip") }, ["blocks/d-02-hero.jpg"], "desktop.jpg");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.page.capturedAt = capturedAt;
    manifest.blocks[0].clip = { kind: "video", file: "blocks/d-02-hero.mp4", width: 1080, height: 450, durationMs: 5000, bytes: 4 };
    await writeFile(manifestPath, JSON.stringify(manifest));
    const audit = emptyAudit(DEFAULT_SLICE_HEIGHT);
    await processManifest(manifestPath, root, storage, audit);
    assert.deepEqual(audit.failures, []);
    return JSON.parse(await readFile(join(page, "images.json"), "utf8")) as PageImages;
  };
  const first = await keysOf("2026-11-24T11:39:13.476Z");
  const retake = await keysOf("2026-12-08T10:52:50.406Z");
  assert.equal(first.images["blocks/d-02-hero.jpg"].webpKey, "shop.com/home/20261124T113913476Z/blocks/d-02-hero.webp");
  assert.equal(retake.images["blocks/d-02-hero.jpg"].webpKey, "shop.com/home/20261208T105250406Z/blocks/d-02-hero.webp");
  assert.equal(retake.images["blocks/d-02-hero.jpg"].thumbnailKey, "shop.com/home/20261208T105250406Z/blocks/d-02-hero_thumb.webp");
  assert.equal(retake.images["desktop.jpg"].thumbnailKey, "shop.com/home/20261208T105250406Z/desktop_thumb.webp");
  assert.equal(retake.clips?.["blocks/d-02-hero.mp4"].key, "shop.com/home/20261208T105250406Z/blocks/d-02-hero.mp4");
  // The source is still the file under the capture root; only the keys moved.
  assert.equal(retake.images["blocks/d-02-hero.jpg"].source, "shop.com/home/blocks/d-02-hero.jpg");
  // Both captures' pictures are in storage side by side.
  assert.ok(objects.has("shop.com/home/20261124T113913476Z/blocks/d-02-hero.webp"));
  assert.ok(objects.has("shop.com/home/20261208T105250406Z/blocks/d-02-hero.webp"));
  assert.ok(!objects.has("shop.com/home/blocks/d-02-hero.webp"));
});

test("captureFolder names a capture's folder by its time, and gives none without one", () => {
  assert.equal(captureFolder("2026-12-08T10:52:50.406Z"), "20261208T105250406Z");
  assert.equal(captureFolder("2026-12-08T11:52:50.406+01:00"), "20261208T105250406Z");
  assert.equal(captureFolder(undefined), null);
  assert.equal(captureFolder("not a date"), null);
});

test("a block's clip goes up as an MP4 beside its picture and is listed under clips", async () => {
  const { root, manifestPath, page } = await captureDir({ "blocks/d-02-hero.jpg": await plainJpeg(1440, 600), "blocks/d-02-hero.mp4": Buffer.from("not really a video") }, ["blocks/d-02-hero.jpg"], null);
  // The helper names only the picture; give the block its clip, as capture-page.ts attachClips does.
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.blocks[0].clip = { kind: "video", file: "blocks/d-02-hero.mp4", width: 1080, height: 450, durationMs: 5000, bytes: 18, rect: { x: 0, y: 0, width: 1440, height: 600 } };
  await writeFile(manifestPath, JSON.stringify(manifest));
  const { storage, objects } = memoryStorage();
  const audit = emptyAudit(DEFAULT_SLICE_HEIGHT);
  await processManifest(manifestPath, root, storage, audit);
  assert.deepEqual(audit.failures, []);
  assert.deepEqual(audit.clips, { total: 1, ok: 1, failed: 0 });
  assert.equal(objects.get("shop.com/home/blocks/d-02-hero.mp4")?.contentType, "video/mp4");
  const local = JSON.parse(await readFile(join(page, "images.json"), "utf8")) as PageImages;
  assert.deepEqual(local.clips, { "blocks/d-02-hero.mp4": { source: "shop.com/home/blocks/d-02-hero.mp4", key: "shop.com/home/blocks/d-02-hero.mp4", bytes: 18 } });
});

test("pictures of an A/B test's versions are encoded and listed like block pictures; a failed one is skipped", async () => {
  const { root, manifestPath, page } = await captureDir({ "blocks/d-03-hero.jpg": await plainJpeg(1440, 600) }, ["blocks/d-03-hero.jpg"], null);
  await mkdir(join(page, "versions"), { recursive: true });
  for (const n of [1, 2]) await writeFile(join(page, `versions/d-03-0a1b2c3d-${n}.jpg`), await plainJpeg(1440, 600));
  // As src/ab-versions.ts writes them: one per version of the block, and a picture that failed has no file.
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const version = (variationId: string, file: string | null) => ({ tool: "intelligems", experimentId: "e1", variationId, viewport: "desktop", ref: "b3", captured: false, file, width: 1440, height: 600, text: "" });
  manifest.abVersions = [version("v1", "versions/d-03-0a1b2c3d-1.jpg"), version("v2", "versions/d-03-0a1b2c3d-2.jpg"), version("v3", null)];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const { storage, objects } = memoryStorage();
  const audit = emptyAudit(DEFAULT_SLICE_HEIGHT);
  await processManifest(manifestPath, root, storage, audit);
  assert.deepEqual(audit.failures, []);
  assert.deepEqual(audit.images, { total: 3, ok: 3, failed: 0, sliced: 0, slices: 0 });
  assert.ok(objects.has("shop.com/home/versions/d-03-0a1b2c3d-2.webp"));
  assert.ok(objects.has("shop.com/home/versions/d-03-0a1b2c3d-2_thumb.webp"));
  const local = JSON.parse(await readFile(join(page, "images.json"), "utf8")) as PageImages;
  assert.deepEqual(Object.keys(local.images).sort(), ["blocks/d-03-hero.jpg", "versions/d-03-0a1b2c3d-1.jpg", "versions/d-03-0a1b2c3d-2.jpg"]);
});

test("the small pictures of a test's versions show the part of the block where the versions differ", async () => {
  const { root, manifestPath, page } = await captureDir({ "blocks/d-03-buy.jpg": await plainJpeg(1440, 1600) }, ["blocks/d-03-buy.jpg"], null);
  await mkdir(join(page, "versions"), { recursive: true });
  // The same block twice, but for one row, 400 x 60 at (900, 620): green in one version, red in the other.
  const versionJpeg = async (colour: [number, number, number]) => {
    const raw = Buffer.alloc(1440 * 1600 * 3, 235);
    for (let y = 620; y < 680; y++) for (let x = 900; x < 1300; x++) raw.set(colour, (y * 1440 + x) * 3);
    return sharp(raw, { raw: { width: 1440, height: 1600, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
  };
  await writeFile(join(page, "versions/d-03-0a1b2c3d-1.jpg"), await versionJpeg(GREEN));
  await writeFile(join(page, "versions/d-03-0a1b2c3d-2.jpg"), await versionJpeg(RED));
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const version = (variationId: string, file: string) => ({ tool: "intelligems", experimentId: "e1", variationId, viewport: "desktop", ref: "b3", captured: false, file, width: 1440, height: 1600, text: "" });
  manifest.abVersions = [version("v1", "versions/d-03-0a1b2c3d-1.jpg"), version("v2", "versions/d-03-0a1b2c3d-2.jpg")];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const { storage, objects } = memoryStorage();
  const audit = emptyAudit(DEFAULT_SLICE_HEIGHT);
  await processManifest(manifestPath, root, storage, audit);
  assert.deepEqual(audit.failures, []);
  const local = JSON.parse(await readFile(join(page, "images.json"), "utf8")) as PageImages;
  const one = local.images["versions/d-03-0a1b2c3d-1.jpg"], two = local.images["versions/d-03-0a1b2c3d-2.jpg"];
  assert.ok(one.thumbnailOf, "the part is recorded");
  assert.deepEqual(one.thumbnailOf, two.thumbnailOf, "the same part for every version");
  assert.ok(one.thumbnailOf!.width < 1440 && one.thumbnailOf!.height < 800, "a part of the block, not all of it");
  assert.equal(local.images["blocks/d-03-buy.jpg"].thumbnailOf, undefined, "the block's own small picture is as before");
  // The full pictures stay whole; the small ones show the row, so they are mostly its colour's neighbours, not the whole grey block.
  assert.deepEqual(await dims(objects.get("shop.com/home/versions/d-03-0a1b2c3d-1.webp")!.body), { format: "webp", width: 1440, height: 1600 });
  const [r1, g1] = await meanColour(objects.get("shop.com/home/versions/d-03-0a1b2c3d-1_thumb.webp")!.body);
  const [r2, g2] = await meanColour(objects.get("shop.com/home/versions/d-03-0a1b2c3d-2_thumb.webp")!.body);
  assert.ok(g1 > r1 + 5 && r2 > g2 + 5, "each small picture shows its version's colour large enough to tell");
});

test("read, conversion and upload failures are counted and reported, the rest still upload", async () => {
  const { root, manifestPath, page } = await captureDir({
    "blocks/d-00-ok.jpg": await plainJpeg(400, 300),
    "blocks/d-01-corrupt.jpg": "not a jpeg at all",
    "blocks/d-03-upload.jpg": await plainJpeg(400, 300),
  }, ["blocks/d-00-ok.jpg", "blocks/d-01-corrupt.jpg", "blocks/d-02-missing.jpg", "blocks/d-03-upload.jpg"], null);
  const { storage, objects } = memoryStorage((key) => key.endsWith("d-03-upload_thumb.webp"));
  const audit = emptyAudit(DEFAULT_SLICE_HEIGHT);

  await processManifest(manifestPath, root, storage, audit);
  assert.deepEqual(audit.manifests, { total: 1, ok: 0, failed: 1 });
  assert.deepEqual(audit.images, { total: 4, ok: 1, failed: 3, sliced: 0, slices: 0 });
  assert.deepEqual(audit.failures.map((f) => [f.stage, f.file.split("/").pop(), f.key?.split("/").pop()]), [
    ["convert", "d-01-corrupt.jpg", undefined],
    ["read", "d-02-missing.jpg", undefined],
    ["upload", "d-03-upload.jpg", "d-03-upload_thumb.webp"],
  ]);
  assert.equal(audit.uploads.failed, 1);
  // Only the image whose every file landed is listed for consumers.
  const local = JSON.parse(await readFile(join(page, "images.json"), "utf8")) as PageImages;
  assert.deepEqual(Object.keys(local.images), ["blocks/d-00-ok.jpg"]);
  assert.ok(objects.has("shop.com/home/blocks/d-00-ok.webp"));
});

test("an unreadable manifest is a manifest failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "sectionary-images-"));
  await writeFile(join(root, "manifest.json"), "{oops");
  const audit = emptyAudit(DEFAULT_SLICE_HEIGHT);
  assert.equal(await processManifest(join(root, "manifest.json"), root, memoryStorage().storage, audit), null);
  assert.deepEqual(audit.manifests, { total: 1, ok: 0, failed: 1 });
  assert.equal(audit.failures[0].stage, "manifest");
});

/** An images.json listing these pictures and clips (what each record holds does not matter to the skip). */
const indexListing = (pictures: string[], clips: string[] = []): PageImages => ({
  version: 1, sliceHeight: DEFAULT_SLICE_HEIGHT,
  images: Object.fromEntries(pictures.map((ref) => [ref, {} as ImageRecord])),
  ...(clips.length ? { clips: Object.fromEntries(clips.map((file) => [file, {} as ClipUpload])) } : {}),
});

test("a page is done when its images.json is at least as new as its manifest and lists every picture and clip it names", () => {
  const manifest = {
    viewports: { desktop: { file: "desktop.jpg" }, mobile: { error: "timeout", status: null } },
    blocks: [{ file: "blocks/d-00-hero.jpg", clip: { file: "blocks/d-00-hero.mp4" } }, { file: null }],
    abVersions: [{ file: "versions/d-00-0a1b2c3d-1.jpg" }, { file: null }],
    abPages: [{ file: "versions/d-page-0a1b2c3d-1.jpg" }, { file: null }],
  } as unknown as Manifest;
  const pictures = ["desktop.jpg", "blocks/d-00-hero.jpg", "versions/d-00-0a1b2c3d-1.jpg", "versions/d-page-0a1b2c3d-1.jpg"];
  const clips = ["blocks/d-00-hero.mp4"];
  assert.deepEqual(filesOf(manifest), { pictures, clips });

  const all = indexListing(pictures, clips);
  assert.equal(alreadyProcessed(manifest, 1_000, all, 2_000), true);
  assert.equal(alreadyProcessed(manifest, 1_000, all, 1_000), true, "written in the same instant as the manifest");
  assert.equal(alreadyProcessed(manifest, 2_000, all, 1_000), false, "the manifest was written again since: a recapture or a retake");
  for (const missing of pictures) {
    assert.equal(alreadyProcessed(manifest, 1_000, indexListing(pictures.filter((p) => p !== missing), clips), 2_000), false, `${missing} failed last time`);
  }
  assert.equal(alreadyProcessed(manifest, 1_000, indexListing(pictures), 2_000), false, "the clip failed last time");
});

test("alreadyProcessedAt: not before the first run, done after it, to do again once the manifest is written again", async () => {
  const { root, manifestPath, page } = await captureDir({ "desktop.jpg": await plainJpeg(400, 300) }, [], "desktop.jpg");
  assert.equal(await alreadyProcessedAt(manifestPath), false, "no images.json yet");
  await processManifest(manifestPath, root, memoryStorage().storage, emptyAudit(DEFAULT_SLICE_HEIGHT));
  // The times are set by hand: two files written within one tick of a file system's clock can carry the same time.
  const now = Date.now() / 1000;
  await utimes(manifestPath, now - 60, now - 60);
  await utimes(join(page, "images.json"), now - 30, now - 30);
  assert.equal(await alreadyProcessedAt(manifestPath), true);
  await utimes(manifestPath, now, now);
  assert.equal(await alreadyProcessedAt(manifestPath), false, "captured again since");
  await utimes(manifestPath, now - 60, now - 60);
  await writeFile(join(page, "images.json"), "{cut short");
  assert.equal(await alreadyProcessedAt(manifestPath), false, "an images.json that will not read");
});

test("a page with a failed picture is not done, so the next run tries it again", async () => {
  const { root, manifestPath, page } = await captureDir({ "blocks/d-00-ok.jpg": await plainJpeg(400, 300) }, ["blocks/d-00-ok.jpg", "blocks/d-01-late.jpg"], null);
  const audit = emptyAudit(DEFAULT_SLICE_HEIGHT);
  await processManifest(manifestPath, root, memoryStorage().storage, audit);
  assert.deepEqual(audit.manifests, { total: 1, ok: 0, failed: 1 });
  const now = Date.now() / 1000;
  await utimes(manifestPath, now - 60, now - 60);
  assert.equal(await alreadyProcessedAt(manifestPath), false);
  // Once the picture reads, the next run does it and the page is done.
  await writeFile(join(page, "blocks/d-01-late.jpg"), await plainJpeg(400, 300));
  await processManifest(manifestPath, root, memoryStorage().storage, emptyAudit(DEFAULT_SLICE_HEIGHT));
  assert.equal(await alreadyProcessedAt(manifestPath), true);
});
