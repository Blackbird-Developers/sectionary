// npm test (web): which address the per-IP rate limits count (server/client-ip.ts), no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clientIp, ipBucket, viewerAddress } from "./client-ip.ts";

const h = (entries: Record<string, string>) => new Headers(entries);

test("IPv4 counts as it is", () => {
  assert.equal(ipBucket("198.51.100.10"), "198.51.100.10");
  assert.equal(ipBucket("::ffff:198.51.100.10"), "198.51.100.10");
  assert.equal(ipBucket("unknown"), "unknown");
});

test("IPv6 counts by its /64, however it is written", () => {
  assert.equal(ipBucket("2001:db8:0:1::1"), "2001:db8:0:1::/64");
  assert.equal(ipBucket("2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd"), "2001:db8:0:1::/64");
  assert.equal(ipBucket("2001:DB8:0:1:ffff::"), "2001:db8:0:1::/64");
  assert.equal(ipBucket("2001:db8::"), "2001:db8:0:0::/64");
  assert.equal(ipBucket("::1"), "0:0:0:0::/64");
  assert.equal(ipBucket("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(ipBucket("64:ff9b::192.0.2.1"), "64:ff9b:0:0::/64");
});

test("CloudFront-Viewer-Address loses its port", () => {
  assert.equal(viewerAddress("198.51.100.10:46532"), "198.51.100.10");
  assert.equal(viewerAddress("2001:db8:0:1::7334:46532"), "2001:db8:0:1::7334");
  assert.equal(viewerAddress("[2001:db8::1]:443"), "2001:db8::1");
});

test("X-Forwarded-For is read TRUSTED_PROXY_HOPS from the end", () => {
  const headers = h({ "x-forwarded-for": "6.6.6.6, 203.0.113.7, 10.0.0.2" });
  assert.equal(clientIp(headers, {}), "10.0.0.2");
  assert.equal(clientIp(headers, { TRUSTED_PROXY_HOPS: "2" }), "203.0.113.7");
  assert.equal(clientIp(headers, { TRUSTED_PROXY_HOPS: "9" }), "6.6.6.6");
  assert.equal(clientIp(h({ "x-real-ip": "203.0.113.9" }), {}), "203.0.113.9");
  assert.equal(clientIp(h({}), {}), "unknown");
});

test("CloudFront's header is trusted only with the origin lock on", () => {
  const headers = h({ "cloudfront-viewer-address": "2001:db8:0:1::5:51000", "x-forwarded-for": "6.6.6.6, 130.176.0.1" });
  assert.equal(clientIp(headers, {}), "130.176.0.1");
  assert.equal(clientIp(headers, { ORIGIN_SECRET: "s" }), "2001:db8:0:1::/64");
  assert.equal(clientIp(h({ "x-forwarded-for": "130.176.0.1" }), { ORIGIN_SECRET: "s" }), "130.176.0.1");
});
