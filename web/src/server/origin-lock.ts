import { createHash, timingSafeEqual } from "node:crypto";

// The origin lock: only requests that came through CloudFront reach the app.
//
// The ECS service has its own public address (*.ecs.eu-west-1.on.aws). A
// request sent straight there skips CloudFront and anything set on it, and
// can carry whatever X-Forwarded-For it likes, so it could pass every per-IP
// limit. CloudFront adds a secret header to each request it forwards (an
// origin custom header); with ORIGIN_SECRET set, proxy.ts turns away any
// request without it.
//
// ORIGIN_SECRET may hold several values, comma-separated, so the secret can be
// changed without downtime: add the new one here, switch CloudFront to it,
// then drop the old one. Unset (local dev, before CloudFront is set up),
// nothing is locked.

export const ORIGIN_HEADER = "x-origin-secret";

/** The load balancer's health check calls the service directly, not through CloudFront. */
const OPEN_PATHS = new Set(["/api/health"]);

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Whether a request for `pathname` carrying `header` (the x-origin-secret value) may reach the app. */
export function originAllowed(pathname: string, header: string | null, env: Partial<Record<string, string>> = process.env): boolean {
  const secrets = (env.ORIGIN_SECRET ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!secrets.length || OPEN_PATHS.has(pathname)) return true;
  if (!header) return false;
  const got = digest(header.trim());
  return secrets.some((s) => timingSafeEqual(digest(s), got));
}
