import { isIP } from "node:net";

// The visitor's address, as the per-IP rate limits (server/rate-limit.ts) count it.
//
// Behind CloudFront and a load balancer the address the server sees is the
// load balancer's, so it has to come from a header, and a header is only as
// good as whoever set it:
//
// - CloudFront-Viewer-Address is set by CloudFront itself. It is used only
//   once the origin lock is on (ORIGIN_SECRET, proxy.ts): then no request
//   reaches the app without passing through CloudFront, so nobody can send
//   the header in themselves.
// - Otherwise X-Forwarded-For, where each proxy appends the address it saw,
//   so the trustworthy entry is the one our own outermost proxy added:
//   TRUSTED_PROXY_HOPS from the end. Anything left of it came from the client.
//
// An IPv6 address counts as its /64 network: one connection usually holds a
// whole /64, so counting single addresses would let one visitor pick a fresh
// address for every request.

/**
 * The address CloudFront-Viewer-Address carries: the viewer's IP and source
 * port, "198.51.100.10:46532" or "2001:db8::1:46532" (the port follows the last colon).
 */
export function viewerAddress(value: string): string {
  const v = value.trim();
  const at = v.lastIndexOf(":");
  return (at > 0 ? v.slice(0, at) : v).replace(/^\[|\]$/g, "");
}

/** An IPv6 address as its /64 network ("2001:db8:0:1::/64"); IPv4, and anything else, as it is. */
export function ipBucket(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const addr = ip.split("%")[0].toLowerCase();
  if (isIP(addr) !== 6) return ip;
  const halves = addr.split("::");
  const parts = (s: string) => (s ? s.split(":") : []);
  const head = parts(halves[0]);
  const tail = halves.length > 1 ? parts(halves[1]) : [];
  // A trailing dotted IPv4 part ("64:ff9b::192.0.2.1") fills two groups.
  const size = (xs: string[]) => xs.reduce((n, x) => n + (x.includes(".") ? 2 : 1), 0);
  const groups = halves.length > 1 ? [...head, ...Array<string>(8 - size(head) - size(tail)).fill("0"), ...tail] : head;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

/** The visitor's address (an IPv6 one as its /64), for per-IP rate limits. */
export function clientIp(headers: Headers, env: Partial<Record<string, string>> = process.env): string {
  const viewer = env.ORIGIN_SECRET?.trim() ? headers.get("cloudfront-viewer-address") : null;
  if (viewer?.trim()) return ipBucket(viewerAddress(viewer));
  const hops = Math.max(1, Number(env.TRUSTED_PROXY_HOPS) || 1);
  const chain = (headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (chain.length) return ipBucket(chain[Math.max(0, chain.length - hops)]);
  return ipBucket(headers.get("x-real-ip")?.trim() || "unknown");
}
