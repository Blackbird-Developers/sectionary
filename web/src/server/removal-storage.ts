import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront";
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";

// Where a removed store's files are deleted (server/store-removal.ts): the images bucket and the CloudFront
// distribution in front of it (docs/AWS.md, "Images"). Settings:
//   IMAGES_BUCKET            the bucket, sectionary-blocks-eu
//   IMAGES_DISTRIBUTION_ID   its CloudFront distribution, E2GU7OCV7AC7N4 (not the site's)
//   S3_PUBLIC_BASE_URL       the address the importer put in front of every key, to turn stored addresses back
//                            into keys (falls back to NEXT_PUBLIC_ASSET_BASE)
//   AWS_REGION               eu-west-1
// The web task's role needs s3:ListBucket and s3:DeleteObject on the bucket, and cloudfront:CreateInvalidation
// on the distribution. Tests put their own in globalThis.blimpRemovalStorage.

export type RemovalStorage = {
  /** The public address in front of every key, or null when stored addresses are paths. */
  publicBase: string | null;
  /** Every key under a folder ("myzoobox.com/"). */
  list(prefix: string): Promise<string[]>;
  /** Deletes the keys; reports what failed rather than throwing for one bad key. */
  remove(keys: string[]): Promise<{ deleted: number; errors: { key: string; message: string }[] }>;
  /** Tells the CDN to forget the paths; returns the invalidation's id. */
  invalidate(paths: string[]): Promise<string>;
};

declare global {
  var blimpRemovalStorage: RemovalStorage | undefined;
}

/** The storage this server deletes from, or null when it is not set up (then nothing is removed). */
export function removalStorage(): RemovalStorage | null {
  if (globalThis.blimpRemovalStorage) return globalThis.blimpRemovalStorage;
  const bucket = process.env.IMAGES_BUCKET?.trim(), distribution = process.env.IMAGES_DISTRIBUTION_ID?.trim();
  if (!bucket || !distribution) return null;
  const region = process.env.AWS_REGION || "eu-west-1";
  const s3 = new S3Client({ region }), cloudfront = new CloudFrontClient({ region });
  const publicBase = (process.env.S3_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_ASSET_BASE || "").trim().replace(/\/+$/, "") || null;
  return {
    publicBase,
    async list(prefix) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
        for (const o of page.Contents ?? []) if (o.Key) keys.push(o.Key);
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return keys;
    },
    async remove(keys) {
      let deleted = 0;
      const errors: { key: string; message: string }[] = [];
      for (let i = 0; i < keys.length; i += 1000) {
        const batch = keys.slice(i, i + 1000);
        try {
          const out = await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }));
          const failed = out.Errors ?? [];
          for (const e of failed) errors.push({ key: e.Key ?? "?", message: `${e.Code ?? ""} ${e.Message ?? ""}`.trim() });
          deleted += batch.length - failed.length;
        } catch (error) {
          for (const key of batch) errors.push({ key, message: error instanceof Error ? error.message : String(error) });
        }
      }
      return { deleted, errors };
    },
    async invalidate(paths) {
      // One invalidation takes up to 3,000 paths; wildcards first, so the store's folders are always in.
      const items = [...new Set(paths)].sort((a, b) => Number(b.endsWith("*")) - Number(a.endsWith("*"))).slice(0, 3000);
      const out = await cloudfront.send(new CreateInvalidationCommand({
        DistributionId: distribution,
        InvalidationBatch: { CallerReference: `remove-store-${Date.now()}`, Paths: { Quantity: items.length, Items: items } },
      }));
      return out.Invalidation?.Id ?? "sent";
    },
  };
}
