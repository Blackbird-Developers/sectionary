"use client";

import { useEffect } from "react";
import { unstable_isUnrecognizedActionError } from "next/navigation";

const RELOADED = "blimp:reloaded-for-new-version";

/**
 * Every error no page catches lands here (there is no error.tsx below it).
 *
 * A page from an older build (an open tab, or a copy CloudFront kept across a
 * deploy) calls form actions the new server does not have: Next throws
 * UnrecognizedActionError ("Server Action ... was not found"). A reload gets
 * the current page and fixes it, so do that once, on its own, rather than show
 * a dead end in the middle of signing in. Once per minute at most, so a server
 * that keeps failing shows the message instead of reloading for ever.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const stale = unstable_isUnrecognizedActionError(error);

  useEffect(() => {
    if (!stale) return;
    const last = Number(sessionStorage.getItem(RELOADED) ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem(RELOADED, String(Date.now()));
    window.location.reload();
  }, [stale]);

  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "grid", placeItems: "center", background: "#0a0a0a", color: "#ededed", fontFamily: "system-ui, sans-serif" }}>
        <title>Blimp</title>
        <div style={{ maxWidth: 360, padding: 24 }}>
          <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>{stale ? "Blimp was just updated" : "This page couldn’t load"}</h1>
          <p style={{ fontSize: 14, margin: "0 0 20px", opacity: 0.8 }}>
            {stale ? "Reloading to get the new version…" : "Reload to try again, or go back."}
          </p>
          <div style={{ display: "flex", gap: 10 }}>
            <button onClick={() => window.location.reload()} style={{ padding: "8px 14px", borderRadius: 6, border: 0, background: "#ededed", color: "#0a0a0a", fontWeight: 600, cursor: "pointer" }}>
              Reload
            </button>
            {!stale && (
              <button onClick={() => retry()} style={{ padding: "8px 14px", borderRadius: 6, border: "1px solid #333", background: "transparent", color: "#ededed", fontWeight: 600, cursor: "pointer" }}>
                Try again
              </button>
            )}
          </div>
        </div>
      </body>
    </html>
  );
}
