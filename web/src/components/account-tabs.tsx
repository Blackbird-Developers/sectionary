"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ACCOUNT_TABS, accountTabHref, isAccountTab, type AccountTab } from "@/lib/account-tabs";
import { cn } from "@/lib/utils";

/**
 * The account page's sections, as links: each is its own address
 * (/account?tab=…), so the server draws only the one asked for and a link
 * from an email or the avatar menu lands on it. One row that scrolls sideways
 * on a phone.
 *
 * The page used to be one long list with anchors (/account#security), and
 * emails already sent point at them: a visit carrying one moves to its tab.
 */
export function AccountTabs({ active }: { active: AccountTab }) {
  useEffect(() => {
    // "#plans" is the plan picker inside the Plan tab: a real anchor there, so it is left alone.
    const hash = window.location.hash.slice(1);
    // A full load, not the router: the router keeps the hash on a same-path move and the tab would not change.
    if (isAccountTab(hash) && hash !== active) window.location.replace(accountTabHref(hash));
  }, [active]);

  return (
    <nav aria-label="Account sections" className="-mx-4 overflow-x-auto border-b px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
      <ul className="flex min-w-max gap-1">
        {ACCOUNT_TABS.map((tab) => {
          const on = tab.id === active;
          return (
            <li key={tab.id}>
              <Link
                href={accountTabHref(tab.id)}
                aria-current={on ? "page" : undefined}
                scroll={false}
                className={cn(
                  "relative inline-flex h-10 items-center rounded-t-lg px-3 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring touch:h-11",
                  on ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
                {on && <span aria-hidden className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-foreground" />}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
