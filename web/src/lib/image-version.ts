// No imports: used by the server (server/blocks.ts, server/sites.ts) and by node tests.

/**
 * An image address marked with the capture it belongs to: `?v=` and the first eight characters of the
 * capture's id. Captures stored before each had its own folder (src/images.ts captureFolder) share one
 * file per block with every other capture of the page, and images are cached for a day (in the browser
 * and at CloudFront), so after a retake was approved the old picture kept showing under the same
 * address. A new address per capture makes the browser fetch the picture again. CloudFront leaves the
 * query out of its cache key, so this costs it nothing; an edge copy older than the overwrite still
 * lasts out its day, which only an invalidation shortens. Unchanged when there is no address or capture.
 */
export function versioned(src: string, version: unknown): string;
export function versioned(src: string | null | undefined, version: unknown): string | null | undefined;
export function versioned(src: string | null | undefined, version: unknown): string | null | undefined {
  if (!src || typeof version !== "string" || !version || src.startsWith("data:")) return src;
  return `${src}${src.includes("?") ? "&" : "?"}v=${version.replace(/-/g, "").slice(0, 8)}`;
}
