import { originAllowed } from "./origin-lock.ts";

// What proxy.ts turns away before a page or route runs. Kept apart from it so npm test can check the
// rules without Next.js.

/** accounts.ts SESSION_COOKIE, repeated here so the proxy loads nothing of the server's. */
export const SESSION_COOKIE = "sx_session";

/**
 * Staff pages that answer a signed-out visitor with a real 404.
 *
 * Their own check answers "not found" too, but the (app) group has a loading.tsx, so the page starts
 * streaming with a 200 before it can check who is asking (Next.js docs: not-found, "Status codes").
 * A signed-in person who is not staff still reaches the page and its not-found: telling them apart
 * needs the database, which a proxy should not wait on.
 */
const STAFF_PAGES = new Set(["/review/lessons"]);

export interface Asked {
  pathname: string;
  /** The x-origin-secret header. */
  origin: string | null;
  hasSession: boolean;
}

/** "forbidden": it did not come through CloudFront. "not-found": a staff page, and no session at all. Null: let it through. */
export function turnedAway(asked: Asked, env: Partial<Record<string, string>> = process.env): "forbidden" | "not-found" | null {
  if (!originAllowed(asked.pathname, asked.origin, env)) return "forbidden";
  if (STAFF_PAGES.has(asked.pathname) && !asked.hasSession) return "not-found";
  return null;
}
