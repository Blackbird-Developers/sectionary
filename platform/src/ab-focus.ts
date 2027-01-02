// The small pictures of A/B test versions made before 2 Jan 2027, cut to where the versions differ.
//
// Since then the image pipeline makes a version's small picture from the part of the block its test changes
// (src/ab-focus.ts, src/images.ts). The pictures made before are the whole block, shown so small that the change
// cannot be seen. This makes those again, from the full pictures already in storage: no store is visited.
//
//   npm run ab-focus                     dry run: which tests would get new small pictures; writes nothing
//   npm run ab-focus -- --host a.com     one store's
//   npm run ab-focus -- --write          uploads the new small pictures, over the old ones
//
// For each test's versions on each block (ab_version_shots): the full pictures are fetched from their public address,
// compared, and each version's small picture is made again from the same part and put at the key it already has. The
// database is only read. A group with one picture, a picture cut into slices (taller than WebP allows), or versions
// that look the same or differ nearly everywhere is left as it is. Run again, it does the same work and writes the
// same files. Browsers and the CDN keep the old small picture for up to a day (max-age=86400).
// Environment (platform/.env): DATABASE_URL; for --write, S3_ENDPOINT, S3_BUCKET, S3_PUBLIC_BASE_URL and the keys.

import { resolve } from "node:path";
import { PutObjectCommand, S3Client, type ObjectCannedACL } from "@aws-sdk/client-s3";
import postgres from "postgres";
import sharp from "sharp";
import { boxWithin, focusOf, type Box } from "../../src/ab-focus.ts";
import { missingS3Settings, s3ClientConfig } from "../../src/s3-settings.ts";

export type ShotRow = { block_id: string; host: string; tool: string; experiment_tool_id: string; variation_tool_id: string; image_key: string; thumbnail_key: string | null };
export type Group = { host: string; test: string; block: string; shots: ShotRow[] };

/** The shots of each test on each block, in the order given. */
export function groupShots(rows: ShotRow[]): Group[] {
  const groups = new Map<string, Group>();
  for (const r of rows) {
    const key = [r.block_id, r.tool, r.experiment_tool_id].join("\n");
    const g = groups.get(key) ?? { host: r.host, test: r.experiment_tool_id, block: r.block_id, shots: [] };
    g.shots.push(r);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** A stored picture address as the key it has in the bucket: the public base, or a leading slash, taken off. Null for another site's address. */
export function keyOf(address: string, base: string | null): string | null {
  const b = base?.replace(/\/$/, "");
  if (b && address.startsWith(`${b}/`)) return address.slice(b.length + 1);
  if (/^https?:\/\//i.test(address)) return null;
  return address.replace(/^\/+/, "");
}

/** Why a group is left as it is, or null when its small pictures can be made again. */
export function skipWhy(g: Group): string | null {
  if (g.shots.length < 2) return "one picture";
  if (g.shots.some((s) => /_s\d{3}\.webp$/.test(s.image_key))) return "a picture cut into slices";
  if (g.shots.some((s) => !s.thumbnail_key)) return "no small picture to replace";
  return null;
}

// As src/images.ts makes a small picture: 600 wide, never enlarged, WebP at 75. That file is not loaded here, since it
// needs the crawler's packages, and only the platform's are installed where this runs and is tested.
const THUMB_WIDTH = 600;
const THUMB_QUALITY = 75;

/** A version's small picture: `box` of its full picture. */
export async function thumbOf(picture: Buffer, box: Box): Promise<Buffer> {
  const m = await sharp(picture, { limitInputPixels: false }).metadata();
  const part = m.width && m.height ? boxWithin(box, { width: m.width, height: m.height }) : null;
  if (!part) throw new Error("the part the versions differ in is outside this picture");
  const width = Math.min(THUMB_WIDTH, part.width);
  const height = Math.max(1, Math.round((part.height * width) / part.width));
  return sharp(picture, { limitInputPixels: false }).extract(part).resize(width, height, { fit: "fill" }).webp({ quality: THUMB_QUALITY }).toBuffer();
}

export type FocusCounts = { groups: number; cut: number; same: number; skipped: number; failed: number; written: number };
export type FocusOptions = {
  host?: string | null; write: boolean; base: string | null;
  /** The full picture at a stored address. */
  fetchPicture: (address: string) => Promise<Buffer>;
  /** Puts a small picture at its key; absent in a dry run. */
  put?: (key: string, body: Buffer) => Promise<void>;
  log?: (line: string) => void;
};

/** One group: the part its versions differ in, and each version's new small picture. Null when there is no such part. */
export async function cutGroup(g: Group, fetchPicture: FocusOptions["fetchPicture"]): Promise<{ box: Box; thumbs: { shot: ShotRow; body: Buffer }[] } | null> {
  const pictures = await Promise.all(g.shots.map((s) => fetchPicture(s.image_key)));
  const box = await focusOf(pictures, undefined, sharp);
  if (!box) return null;
  const thumbs: { shot: ShotRow; body: Buffer }[] = [];
  for (const [i, shot] of g.shots.entries()) thumbs.push({ shot, body: await thumbOf(pictures[i], box) });
  return { box, thumbs };
}

export async function focusShots(sql: postgres.Sql, opts: FocusOptions): Promise<FocusCounts> {
  const log = opts.log ?? console.log;
  const counts: FocusCounts = { groups: 0, cut: 0, same: 0, skipped: 0, failed: 0, written: 0 };
  const rows = await sql<ShotRow[]>`
    SELECT block_id, host, tool, experiment_tool_id, variation_tool_id, image_key, thumbnail_key
    FROM ab_version_shots
    WHERE ${opts.host ? sql`host = ${opts.host}` : sql`true`}
    ORDER BY host, experiment_tool_id, block_id, captured DESC, variation_tool_id`;
  for (const g of groupShots(rows)) {
    counts.groups++;
    const label = `${g.host}  test ${g.test.slice(0, 8)}  block ${g.block.slice(0, 8)}`;
    const why = skipWhy(g);
    if (why) { counts.skipped++; log(`left       ${label}: ${why}`); continue; }
    try {
      const cut = await cutGroup(g, opts.fetchPicture);
      if (!cut) { counts.same++; log(`left       ${label}: the versions look the same, or differ nearly everywhere`); continue; }
      counts.cut++;
      const part = `${cut.box.width}x${cut.box.height} at ${cut.box.left},${cut.box.top}`;
      if (!opts.write || !opts.put) { log(`would cut  ${label}: ${g.shots.length} pictures to ${part}`); continue; }
      for (const t of cut.thumbs) {
        const key = keyOf(t.shot.thumbnail_key!, opts.base);
        if (!key) throw new Error(`the small picture is not in our bucket: ${t.shot.thumbnail_key}`);
        await opts.put(key, t.body);
        counts.written++;
      }
      log(`cut        ${label}: ${g.shots.length} pictures to ${part}`);
    } catch (e) {
      counts.failed++;
      log(`FAILED     ${label}: ${(e as Error).message}`);
    }
  }
  return counts;
}

export function parseArgs(argv: string[]): { host: string | null; write: boolean } {
  const out = { host: null as string | null, write: false };
  for (let i = 0; i < argv.length; i++) {
    const [name, inline] = argv[i].split(/=(.*)/s, 2);
    if (name === "--write") out.write = true;
    else if (name === "--host") {
      out.host = (inline ?? argv[++i] ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "") || null;
      if (!out.host) throw new Error("--host takes a store, such as --host gruns.co");
    } else throw new Error(`Unknown option ${argv[i]}. ab-focus takes --host <store> and --write.`);
  }
  return out;
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const args = parseArgs(process.argv.slice(2));
  const base = process.env.S3_PUBLIC_BASE_URL?.trim() || null;
  let put: FocusOptions["put"];
  if (args.write) {
    const missing = missingS3Settings();
    if (missing.length) throw new Error(`Missing ${missing.join(", ")} (platform/.env): --write uploads the new small pictures.`);
    const s3 = new S3Client({ ...s3ClientConfig(), maxAttempts: 4 });
    const ACL = (process.env.S3_ACL || undefined) as ObjectCannedACL | undefined;
    put = async (Key, Body) => { await s3.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET!, Key, Body, ContentType: "image/webp", ACL, CacheControl: "public, max-age=86400" })); };
  }
  const fetchPicture = async (address: string) => {
    const at = /^https?:\/\//i.test(address) ? address : base ? `${base.replace(/\/$/, "")}/${address.replace(/^\/+/, "")}` : null;
    if (!at) throw new Error(`no address for ${address}: set S3_PUBLIC_BASE_URL`);
    const res = await fetch(at);
    if (!res.ok) throw new Error(`${res.status} for ${at}`);
    return Buffer.from(await res.arrayBuffer());
  };
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const c = await focusShots(sql, { ...args, base, fetchPicture, put });
    console.log(`Tests on blocks: ${c.groups}; ${c.cut} ${args.write ? "cut" : "to cut"} to where the versions differ${args.write ? ` (${c.written} small pictures written)` : ""}, ${c.same} the same or different all over, ${c.skipped} left${c.failed ? `, ${c.failed} FAILED` : ""}.`);
    if (!args.write) console.log("Dry run: nothing written. --write uploads the new small pictures.");
    if (c.failed) process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
