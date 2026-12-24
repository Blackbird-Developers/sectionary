// Where a Watch look leaves from (src/watch-worker.ts), read from a stand-in for the AWS task metadata served on this
// computer. No AWS, no network beyond 127.0.0.1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { measureWorker, regionOfZone, REGION_COUNTRY } from './watch-worker.js';

async function metadata(answer: (path: string) => { status: number; body: string }): Promise<{ uri: string; server: Server; asked: string[] }> {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url ?? '');
    const a = answer(req.url ?? '');
    res.writeHead(a.status, { 'content-type': 'application/json' });
    res.end(a.body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { uri: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v4/abc-123`, server, asked };
}

test('a zone names its region', () => {
  assert.equal(regionOfZone('eu-west-1b'), 'eu-west-1');
  assert.equal(regionOfZone('us-east-1-bos-1a'), 'us-east-1');
  assert.equal(regionOfZone('us-gov-west-1a'), 'us-gov-west-1');
  assert.equal(regionOfZone('nowhere'), null);
  assert.equal(REGION_COUNTRY['eu-west-1'], 'IE', 'where the crawler runs today');
});

test("the task's own metadata gives the country, read for the look", async () => {
  const m = await metadata((p) => (p === '/v4/abc-123/task' ? { status: 200, body: JSON.stringify({ Cluster: 'x', AvailabilityZone: 'eu-west-1c' }) } : { status: 404, body: '{}' }));
  try {
    assert.deepEqual(await measureWorker({ ECS_CONTAINER_METADATA_URI_V4: m.uri }), { market: 'IE', region: 'eu-west-1', from: 'ecs-task-metadata' });
    assert.deepEqual(m.asked, ['/v4/abc-123/task']);
  } finally { m.server.close(); }
});

test('off AWS, or when the metadata cannot tell, the country is unknown and says why', async () => {
  const none = await measureWorker({});
  assert.equal(none.market, null);
  assert.match((none as { why: string }).why, /not running as an AWS task/);

  const m = await metadata((p) => (p.endsWith('/task') ? { status: 200, body: JSON.stringify({ AvailabilityZone: 'me-central-1a' }) } : { status: 500, body: '' }));
  try {
    const unknown = await measureWorker({ ECS_CONTAINER_METADATA_URI_V4: m.uri });
    assert.deepEqual([unknown.market, unknown.region], [null, 'me-central-1'], 'a region not in the table is never guessed');
  } finally { m.server.close(); }

  const broken = await metadata(() => ({ status: 503, body: '' }));
  try {
    const r = await measureWorker({ ECS_CONTAINER_METADATA_URI_V4: broken.uri });
    assert.deepEqual([r.market, (r as { why: string }).why], [null, 'the task metadata answered 503']);
  } finally { broken.server.close(); }

  const gone = await measureWorker({ ECS_CONTAINER_METADATA_URI_V4: 'http://127.0.0.1:9/v4/x' }, fetch, 500);
  assert.equal(gone.market, null);
  assert.match((gone as { why: string }).why, /could not be read/);
});
