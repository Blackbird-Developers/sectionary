// The crawler visits only the public internet.
//
// Store addresses come from third parties (Tranco, Firecrawl, design
// galleries), so a "store" could point its DNS at, or redirect to, an address
// inside the network the crawler runs on: the cloud metadata service
// (169.254.169.254), the machine itself (127.0.0.1), or a home or office
// network. Without a check, that page would be screenshotted and its text kept.
//
// Two layers, because neither tool offers one hook for everything:
//
// * fetch (crawlerFetch, src/polite.ts): the connector checks the address the
//   socket actually reached, after DNS and before any HTTP is sent. That
//   covers names, bare IPs, every redirect hop and DNS answers that change
//   between lookups.
// * Playwright: guardContext() resolves each request's host first and stops
//   private ones, and servedPrivately() checks the address the page really
//   came from, which catches redirects and DNS that answered differently for
//   the browser.
//
// CRAWLER_ALLOW_PRIVATE=1 turns both off, for tests against a local server.
import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import type { BrowserContext, Response, Route } from 'playwright';

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private (RFC 1918)
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local (ULA), including AWS's fd00:ec2::254 metadata
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) blocked.addSubnet(net, bits, 'ipv6');

const allowed = () => process.env.CRAWLER_ALLOW_PRIVATE === '1';
/** Whether CRAWLER_ALLOW_PRIVATE=1 lets the crawler reach this computer (tests against a local server only). */
export const privateAllowed = allowed;

/** Whether `ip` is an address the crawler must not visit. An IPv4-mapped IPv6 address counts as its IPv4 one. */
export function isPrivateAddress(ip: string): boolean {
  const addr = ip.replace(/^\[|\]$/g, '').split('%')[0];
  const family = isIP(addr);
  if (family === 4) return blocked.check(addr, 'ipv4');
  if (family === 6) {
    // NAT64 (64:ff9b::/96) carries an IPv4 address in its last 32 bits, dotted or as two hex groups.
    const dotted = /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
    if (dotted) return blocked.check(dotted[1], 'ipv4');
    const hex = /^64:ff9b::(?:([0-9a-f]{1,4}):)?([0-9a-f]{1,4})$/i.exec(addr);
    if (hex) {
      const n = (parseInt(hex[1] ?? '0', 16) << 16) | parseInt(hex[2], 16);
      return blocked.check([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'), 'ipv4');
    }
    return blocked.check(addr, 'ipv6');
  }
  return true; // not an address at all: refuse rather than guess
}

/** Thrown, or given as the error, when a request would reach a private address. */
export class PrivateAddressError extends Error {
  readonly code = 'PRIVATE_ADDRESS';
  constructor(where: string) {
    super(`refused: ${where} is a private or reserved address`);
  }
}

/**
 * For undici's connector: the error to fail a fresh socket with, or null when
 * its remote address is public (or the check is off).
 */
export function socketRefusal(remoteAddress: string | undefined, host: string): PrivateAddressError | null {
  if (allowed()) return null;
  if (!remoteAddress || isPrivateAddress(remoteAddress)) return new PrivateAddressError(`${host} (${remoteAddress ?? 'no address'})`);
  return null;
}

// Hosts already resolved, so a page's hundred requests to one CDN cost one lookup.
const HOST_TTL_MS = 5 * 60_000;
const hostCache = new Map<string, { at: number; private: boolean }>();

/** Whether any address `host` resolves to is private. A name that does not resolve is left to the browser to fail on. */
export async function hostIsPrivate(host: string): Promise<boolean> {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(h)) return isPrivateAddress(h);
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  const hit = hostCache.get(h);
  if (hit && Date.now() - hit.at < HOST_TTL_MS) return hit.private;
  let result = false;
  try {
    result = (await lookup(h, { all: true, verbatim: true })).some((a) => isPrivateAddress(a.address));
  } catch {
    result = false;
  }
  if (hostCache.size > 5000) hostCache.clear();
  hostCache.set(h, { at: Date.now(), private: result });
  return result;
}

/**
 * Stops every request from this context to a private address. Register it
 * after the context's other routes: Playwright runs the last registered route
 * first, and this one passes allowed requests on to the rest.
 */
export async function guardContext(context: BrowserContext): Promise<void> {
  if (allowed()) return;
  await context.route('**/*', async (route: Route) => {
    let host = '';
    try {
      const u = new URL(route.request().url());
      if (u.protocol === 'http:' || u.protocol === 'https:') host = u.hostname;
    } catch {
      /* not a URL the network sees */
    }
    if (host && (await hostIsPrivate(host))) return route.abort('blockedbyclient').catch(() => {});
    return route.fallback().catch(() => {});
  });
}

/** Whether the page's response came from a private address (after any redirects, as the browser connected). */
export async function servedPrivately(resp: Response | null): Promise<boolean> {
  if (!resp || allowed()) return false;
  const addr = await resp.serverAddr().catch(() => null);
  return addr ? isPrivateAddress(addr.ipAddress) : false;
}
