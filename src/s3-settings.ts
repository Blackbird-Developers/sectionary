// The block bucket's settings, read by the image pipeline (npm run image-process) and by ops/hello-capture.ts: the
// S3_* values of .env.example.
//
// The two keys, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, may be left out where the process has AWS credentials from
// its container: the crawler's task in AWS (docs/CRAWLER-AWS.md) runs with a role that may upload to the bucket, so it
// holds no keys. Anywhere else they are needed, as before.
import type { S3ClientConfig } from '@aws-sdk/client-s3';

/** Whether this process gets AWS credentials from its container: ECS sets one of these in a task that has a role. */
export function hasTaskRole(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || env.AWS_CONTAINER_CREDENTIALS_FULL_URI);
}

/** The S3_* settings an upload needs that are not set, in the order .env.example lists them. */
export function missingS3Settings(env: NodeJS.ProcessEnv = process.env): string[] {
  const roleOnly = hasTaskRole(env) && !env.S3_ACCESS_KEY_ID && !env.S3_SECRET_ACCESS_KEY;
  const names = ['S3_ENDPOINT', 'S3_BUCKET', ...(roleOnly ? [] : ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']), 'S3_PUBLIC_BASE_URL'];
  return names.filter((name) => !env[name]);
}

/** The client's settings: the keys when they are set, else nothing, and the SDK finds the task's role by itself. */
export function s3ClientConfig(env: NodeJS.ProcessEnv = process.env): S3ClientConfig {
  return {
    region: env.S3_REGION || 'auto',
    endpoint: env.S3_ENDPOINT,
    ...(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? { credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } }
      : {}),
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true', // MinIO and other local S3s
  };
}
