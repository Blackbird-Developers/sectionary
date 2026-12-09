// Image pipeline (SEC-9): JPEG -> WebP (full, or slices when taller than WebP
// allows) + 600px thumbnail + blurhash -> S3-compatible object storage.
//
//   npm run image-process -- data/myzoobox.com            # audit to data/images
//   npm run image-process -- data/myzoobox.com out/dir    # audit elsewhere
//   npm run image-process -- data --force                 # every page, done or not
//
// Keys always start at the folder above the store's folder (myzoobox.com/home/...),
// whether you point it at data, a run folder, one store or one page (captureRoot).
//
// The work is in src/images.ts (slicing, keys, images.json); this file reads the
// S3_* settings and uploads. Every page gets an images.json next to its
// manifest, which platform/src/import.ts reads. A run ends with
// <out>/_audit-<timestamp>.json and exits 1 if any image, upload or manifest failed.
//
// A page already done is skipped, so a run over the whole data folder does only
// the pages captured since and those that failed. Done means its images.json is
// at least as new as its manifest (a recapture or a retake writes a new manifest)
// and lists every picture and clip the manifest names (a run that failed on one
// writes images.json without it); see alreadyProcessed in src/images.ts.
// --force does every page. It is needed:
//   - after changing IMAGE_SLICE_HEIGHT, to cut the pages done before again;
//   - after a run that died between writing a page's images.json and uploading it
//     (src/images.ts writes it next to the manifest first), or whose upload of it
//     failed (the run's audit lists it): that page looks done, but storage has no
//     images.json for it.
//
// IMAGE_SLICE_HEIGHT (default 8192, at most 16383) sets the slice height.

import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { S3Client, PutObjectCommand, type ObjectCannedACL } from "@aws-sdk/client-s3";
import { DEFAULT_SLICE_HEIGHT, alreadyProcessedAt, emptyAudit, processManifest, type Storage } from "./images.js";
import { captureRoot } from "./capture-root.js";
import { missingS3Settings, s3ClientConfig } from "./s3-settings.js";

// Same S3_* names as platform/.env, so the importer's S3_PUBLIC_BASE_URL matches what was uploaded.
try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}

async function manifestsAt(input: string): Promise<string[]> {
  if ((await stat(input)).isFile()) return [input];
  const found: string[] = [];
  for (const entry of await readdir(input, { withFileTypes: true })) {
    const path = resolve(input, entry.name);
    if (entry.isDirectory()) found.push(...await manifestsAt(path));
    else if (entry.name === "manifest.json") found.push(path);
  }
  return found.sort();
}

function s3Storage(): { storage: Storage; bucket: string; publicUrl: string } {
  // The keys may be left out in the crawler's task in AWS, which uploads with its role (src/s3-settings.ts).
  const missing = missingS3Settings();
  if (missing.length) {
    console.error(`Missing ${missing.join(", ")}. Set them in .env (see .env.example); there are no defaults.`);
    process.exit(1);
  }
  const bucket = process.env.S3_BUCKET!;
  const s3 = new S3Client({
    ...s3ClientConfig(),
    maxAttempts: 4, // the SDK backs off and retries throttling and 5xx
  });
  // DigitalOcean Spaces (and S3) keep an upload private unless it says otherwise,
  // so the site's <img> tags would get 403; R2 ignores ACLs and is public by bucket setting.
  const ACL = (process.env.S3_ACL || undefined) as ObjectCannedACL | undefined;
  return {
    bucket,
    publicUrl: process.env.S3_PUBLIC_BASE_URL!.replace(/\/$/, ""),
    storage: { put: async (Key, Body, ContentType) => { await s3.send(new PutObjectCommand({ Bucket: bucket, Key, Body, ContentType, ACL, CacheControl: "public, max-age=86400" })); } },
  };
}

const force = process.argv.includes("--force");
const [inputArg, outputArg] = process.argv.slice(2).filter((a) => a !== "--force");
const input = resolve(inputArg ?? "fixtures/manifests");
const output = resolve(outputArg ?? "data/images");
const sliceHeight = Number(process.env.IMAGE_SLICE_HEIGHT || DEFAULT_SLICE_HEIGHT);

const manifestPaths = await manifestsAt(input);
if (!manifestPaths.length) {
  console.error(`No manifest.json files found under ${input}`);
  process.exit(1);
}
// Same root rule as the importer, so both derive the same keys.
const root = captureRoot(input, (await stat(input)).isDirectory());
const { storage, bucket, publicUrl } = s3Storage();
const audit = emptyAudit(sliceHeight);
// The pages already done are left out, unless --force (see the top of this file).
const toProcess: string[] = [];
for (const manifestPath of manifestPaths) if (force || !(await alreadyProcessedAt(manifestPath))) toProcess.push(manifestPath);
const skipped = manifestPaths.length - toProcess.length;
console.log(`Processing ${toProcess.length} manifests into ${bucket} (${publicUrl}), slices of ${sliceHeight}px${skipped ? `; ${skipped} already done, skipped (--force does them again)` : ""}...`);

for (const manifestPath of toProcess) {
  const page = await processManifest(manifestPath, root, storage, audit, sliceHeight);
  const sliced = page ? Object.values(page.images).filter((i) => i.slices.length).length : 0;
  console.log(`  ${manifestPath.slice(root.length + 1)}: ${page ? Object.keys(page.images).length : 0} images${sliced ? `, ${sliced} sliced` : ""}`);
}
audit.finishedAt = new Date().toISOString();

await mkdir(output, { recursive: true });
const auditPath = resolve(output, `_audit-${audit.startedAt.replace(/[:.]/g, "-")}.json`);
await writeFile(auditPath, JSON.stringify({ ...audit, bucket, publicUrl }, null, 2));
console.log(`\nAudit: ${auditPath}`);
console.log(`  Manifests: ${audit.manifests.ok}/${audit.manifests.total} ok`);
if (skipped) console.log(`  Skipped: ${skipped} manifests already done`);
console.log(`  Images: ${audit.images.ok}/${audit.images.total} ok, ${audit.images.sliced} sliced into ${audit.images.slices} slices`);
console.log(`  Uploads: ${audit.uploads.ok}/${audit.uploads.total} ok, ${(audit.uploads.bytes / 1024 / 1024).toFixed(2)} MB`);
if (audit.clips.total) console.log(`  Clips: ${audit.clips.ok}/${audit.clips.total} ok`);
for (const f of audit.failures.slice(0, 20)) console.error(`  FAILED ${f.stage} ${f.file}${f.key ? ` -> ${f.key}` : ""}: ${f.error}`);
process.exit(audit.failures.length ? 1 : 0);
