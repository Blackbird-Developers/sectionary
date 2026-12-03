// The folder image keys are measured from, shared by the image pipeline
// (src/image-pipeline.ts) and the importer (platform/src/import.ts) so both derive
// the same keys.
//
// Keys must start with the store's host (myzoobox.com/home/blocks/...). Pointing
// either tool at one store's folder (data/myzoobox.com) or one page used to make
// that folder the root, so keys came out as home/blocks/... with no store in them,
// and the next store processed that way overwrote them (3 Dec 2026).
//
// Captures are laid out <root>/<host>/<page>/manifest.json. So:
//   a store's folder (named like a host)          -> the folder above it
//   a page's folder, or a manifest.json, whose
//   parent is named like a host                   -> the folder above that store
//   anything else (data, data/rr-2026-11-18/run-3) -> the folder itself, as before
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const HOST = /^(?=.{4,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const isHost = (dir: string) => HOST.test(basename(dir));

export function captureRoot(input: string, isDirectory: boolean): string {
  const dir = resolve(isDirectory ? input : dirname(input));
  if (isHost(dir)) return dirname(dir);
  if (existsSync(join(dir, "manifest.json")) && isHost(dirname(dir))) return dirname(dirname(dir));
  return dir;
}
