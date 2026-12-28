import type { NextConfig } from "next";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { WALL_KEYS } from "./src/lib/wall-keys";

const dev = process.env.NODE_ENV === "development";

/**
 * The migrations this build expects the database to have (platform/drizzle),
 * baked in so a new server can refuse traffic until they are applied
 * (src/server/migrations.ts). Empty when platform/ is not beside web/, which
 * turns the check off rather than failing the build.
 */
function migrationNames(): string {
  try {
    return readdirSync(join(__dirname, "../platform/drizzle")).filter((f) => f.endsWith(".sql")).sort().join(",");
  } catch {
    return "";
  }
}

/**
 * The site's own host (from NEXT_PUBLIC_SITE_URL, a build argument), for
 * Server Actions. Next.js refuses a form post whose Origin is not the request's
 * host; behind CloudFront the request reaches the server under the ECS
 * address, not www.getblimp.ai, so without this every form (sign-in, welcome)
 * fails with "Invalid Server Actions request". Empty when the URL is unset.
 */
function siteHosts(): string[] {
  try {
    return process.env.NEXT_PUBLIC_SITE_URL ? [new URL(process.env.NEXT_PUBLIC_SITE_URL).host] : [];
  } catch {
    return [];
  }
}

const nextConfig: NextConfig = {
  env: { SECTIONARY_MIGRATIONS: migrationNames() },
  // Version skew (docs/AWS.md "Deploys and old pages"): a rollout runs the old
  // and new servers side by side for about ten minutes, and CloudFront can keep
  // an older page. With a deployment ID (the commit, a build argument) Next
  // notices a browser on another build and loads the page in full instead of
  // asking the wrong server for pages and scripts it does not have. Unset
  // locally and in CI, which turns it off.
  deploymentId: process.env.DEPLOYMENT_VERSION || undefined,
  experimental: { serverActions: { allowedOrigins: siteHosts() } },
  // A self-contained server in .next/standalone (server.js and only the
  // node_modules it uses), for the Docker image AWS ECS runs
  // (web/Dockerfile, docs/AWS.md). Vercel builds it the same as before.
  output: "standalone",
  // web/ is the project, not the repo root that the second package-lock.json
  // there suggests: server.js lands in .next/standalone/ on every machine.
  outputFileTracingRoot: __dirname,
  turbopack: { root: __dirname },

  // Lets a phone on the same Wi-Fi open the dev server by the Mac's address
  // (http://192.168.x.x:3000). Without it Next.js blocks the dev scripts for
  // any host but localhost and the page never hydrates. Development only.
  // 127.0.0.1: the Watch demo's doors, so it keeps cookies apart from other
  // local servers on localhost (BLIMP-90).
  allowedDevOrigins: ["192.168.*.*", "127.0.0.1"],

  // Development only: DEV_API_PROXY=https://sectionary-pink.vercel.app sends
  // /api/* to that deployment, so with the NEXT_PUBLIC_*_SRC values set to the
  // /api paths the wall, Sites and Flows show real blocks without a database.
  // Pair it with the dev plan switch (bottom right) to see Free and signed out.
  async rewrites() {
    const target = process.env.NODE_ENV === "development" ? process.env.DEV_API_PROXY?.replace(/\/+$/, "") : undefined;
    return target ? { beforeFiles: [{ source: "/api/:path*", destination: `${target}/api/:path*` }], afterFiles: [], fallback: [] } : [];
  },

  // The "Pages" tab became Flows (SEC-20). A real redirect, so old links and
  // bookmarks move for good rather than bouncing through a meta refresh.
  async redirects() {
    return [
      { source: "/pages", destination: "/flows", permanent: true },
      // The home address (22 Dec 2026): Sites is where Blimp starts, and the wall of blocks that lived here is at
      // /blocks. An old link to the wall is known by what it carries (lib/wall-keys.ts) and is sent on with it; every
      // other visit, tracking tags and all, goes to Sites. Here and not in the page: a page's redirect() runs after
      // (app)/loading.tsx has gone out, so it reached browsers as a 200 with a meta refresh (Leke's review of PR 218).
      // Not permanent: what the home address opens may change again, and browsers keep a 308 for good.
      ...WALL_KEYS.map((key) => ({ source: "/", has: [{ type: "query" as const, key }], destination: "/blocks", permanent: false })),
      { source: "/", destination: "/sites", permanent: false },
    ];
  },

  // Security headers on every response. No other site may frame ours (so the
  // sign-in, two-step and account pages cannot be dressed up as a click-trap),
  // HTTPS only, no MIME sniffing, no full URLs (share slugs, tokens) sent to
  // other sites. Not a script-src policy: Paddle.js and Next's inline scripts
  // would need one tuned and tested first. No form-action either: the billing
  // buttons are forms that redirect to Paddle, which form-action would block.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
          // The script policy to enforce later, reported only for now: the
          // browser console lists anything it would have blocked. Scripts from
          // this site and Paddle only. Once Paddle checkout and every page show
          // no reports, move this into Content-Security-Policy above.
          { key: "Content-Security-Policy-Report-Only", value: `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""} https://cdn.paddle.com https://*.paddle.com; object-src 'none'; base-uri 'self'` },
        ],
      },
    ];
  },
};

export default nextConfig;
