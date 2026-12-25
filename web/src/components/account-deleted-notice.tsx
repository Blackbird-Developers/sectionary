"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";

/**
 * The line after "Delete my account" (account/actions.ts sends the browser to /blocks?account=deleted). Read in the
 * browser so the home page stays static; the query goes from the address bar once read, so a reload or a shared
 * link does not show it again.
 */
export function AccountDeletedNotice() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("account") !== "deleted") return;
    url.searchParams.delete("account");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    // Reading the address bar is outside React: one render after it, on purpose.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setShown(true);
  }, []);
  if (!shown) return null;
  return (
    <div role="status" className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-md items-start gap-3 rounded-xl border bg-card p-4 text-[13px] shadow-lg">
      <p className="flex-1 text-pretty">Your account and its data are deleted. Thanks for trying Blimp.</p>
      <button type="button" aria-label="Close" onClick={() => setShown(false)} className="rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}
