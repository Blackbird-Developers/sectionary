// npm test: the block bucket's settings (src/s3-settings.ts). Keys are needed as before, except in a container that has
// an AWS role of its own, as the crawler's task in AWS does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasTaskRole, missingS3Settings, s3ClientConfig } from './s3-settings.js';

const place = { S3_ENDPOINT: 'https://s3.eu-west-1.amazonaws.com', S3_REGION: 'eu-west-1', S3_BUCKET: 'sectionary-blocks-eu', S3_PUBLIC_BASE_URL: 'https://d1jstas0718wp8.cloudfront.net' };
const keys = { S3_ACCESS_KEY_ID: 'AKIAEXAMPLE', S3_SECRET_ACCESS_KEY: 'secret' };
const role = { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/v2/credentials/abc' };

test('on a computer, all five settings are needed, in .env.example\'s order', () => {
  assert.deepEqual(missingS3Settings({}), ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_PUBLIC_BASE_URL']);
  assert.deepEqual(missingS3Settings({ ...place }), ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']);
  assert.deepEqual(missingS3Settings({ ...place, ...keys }), []);
  assert.equal(hasTaskRole({ ...place, ...keys }), false);
});

test('in a task with a role, the keys may be left out, and the client then has none', () => {
  assert.equal(hasTaskRole(role), true);
  assert.equal(hasTaskRole({ AWS_CONTAINER_CREDENTIALS_FULL_URI: 'http://169.254.170.23/v1/credentials' }), true);
  assert.deepEqual(missingS3Settings({ ...place, ...role }), []);
  assert.deepEqual(missingS3Settings({ ...role }), ['S3_ENDPOINT', 'S3_BUCKET', 'S3_PUBLIC_BASE_URL']);
  assert.deepEqual(missingS3Settings({ ...place, ...role, S3_ACCESS_KEY_ID: 'AKIAEXAMPLE' }), ['S3_SECRET_ACCESS_KEY'], 'half a key pair is still a mistake');
  const config = s3ClientConfig({ ...place, ...role });
  assert.equal(config.credentials, undefined, 'the SDK finds the role by itself');
  assert.equal(config.region, 'eu-west-1');
  assert.equal(config.endpoint, place.S3_ENDPOINT);
});

test('keys that are set are used, as before', () => {
  assert.deepEqual(s3ClientConfig({ ...place, ...keys, ...role }).credentials, { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' });
  assert.deepEqual(s3ClientConfig({ S3_ENDPOINT: 'http://localhost:9000', S3_FORCE_PATH_STYLE: 'true', ...keys }),
    { region: 'auto', endpoint: 'http://localhost:9000', credentials: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' }, forcePathStyle: true });
});
