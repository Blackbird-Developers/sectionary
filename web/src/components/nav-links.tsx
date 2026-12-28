"use client";

import { useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bookmark, Eye, Flag, FlaskConical, Store } from "lucide-react";
import { useCanWatch, useIsStaff } from "@/lib/account";
import { useUnreadAlerts } from "@/lib/follows-client";
import { currentSection, defaultSection, subscribeVisits } from "@/lib/nav-history";

/**
 * The two sections Blimp is for (Art, 22 Dec 2026): the stores, and their A/B tests. Blocks and Flows are no longer
 * in the bar: their pages stay, reached from a store, the search and their own addresses.
 */
const NAV = [
  { href: "/sites", label: "Sites", icon: Store },
  { href: "/tests", label: "A/B tests", icon: FlaskConical },
];
/** What a person saved: a tool, not a section, so an icon beside the account on wide screens and a tab on phones. */
const BOARDS = { href: "/boards", label: "Boards", icon: Bookmark };
/** The section whose dot says the stores the account follows started or ended A/B tests since it last looked. */
const ALERTS = "/tests";
const newAlerts = (n: number) => `, ${n} new alert${n === 1 ? "" : "s"}`;

/** Staff only: the review queue (users.is_staff). The page and its data refuse everyone else on the server. */
const REVIEW = { href: "/review", label: "Review", icon: Flag };

/**
 * Competitor Watch: only for an account in the pilot while Watch is on (`watch` in /api/account, from the same W06
 * check as the pages). Nobody else sees the entry, and /watch answers them a 404 as a page that does not exist.
 */
const WATCH = { href: "/watch", label: "Watch", icon: Eye };

/** The sections this viewer gets: the two, with Watch right after A/B tests for the pilot and Review last for staff, once the account has answered. */
function useNav() {
  const watch = useCanWatch(), staff = useIsStaff();
  return [...NAV.flatMap((n) => (watch && n.href === ALERTS ? [n, WATCH] : [n])), ...(staff ? [REVIEW] : [])];
}

/**
 * The section to mark as current. Store and flow pages keep the section the
 * person came from (lib/nav-history), so arriving from Flows or a search
 * doesn't light up Sites. Server render and first paint use the page's own
 * default, so hydration matches.
 */
function useSection() {
  const pathname = usePathname();
  const section = useSyncExternalStore(subscribeVisits, () => currentSection(pathname), () => defaultSection(pathname));
  // A store's page reached from Blocks or Flows kept that section, which the bar no longer shows: it is a Sites page.
  return (section === "/" || section === "/flows") && pathname.startsWith("/sites/") ? "/sites" : section;
}

/**
 * The two sections (and Review, for staff), in the top bar from tablet width up. A client component
 * only to mark the current one, which screen readers announce ("current
 * page") and the pill picks up. On phones they are the tab bar below, with Boards.
 */
export function NavLinks() {
  const section = useSection();
  const nav = useNav();
  const unread = useUnreadAlerts();
  return (
    <nav aria-label="Primary" className="ml-2 hidden items-center gap-0.5 md:flex">
      {nav.map((n) => (
        <Link
          key={n.href}
          href={n.href}
          aria-current={section === n.href ? "page" : undefined}
          className="inline-flex h-8 items-center rounded-full px-3 text-[13px] font-medium text-muted-foreground transition-colors duration-150 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-muted aria-[current=page]:text-foreground"
        >
          {n.label}
          {n.href === ALERTS && unread > 0 && (
            <>
              <span aria-hidden className="ml-1.5 size-1.5 rounded-full bg-primary" />
              <span className="sr-only">{newAlerts(unread)}</span>
            </>
          )}
        </Link>
      ))}
    </nav>
  );
}

/** Boards, as an icon in the top bar from tablet width up (on phones it is a tab). */
export function BoardsLink() {
  const section = useSection();
  return (
    <Link
      href={BOARDS.href}
      aria-label="Boards"
      title="Boards"
      aria-current={section === BOARDS.href ? "page" : undefined}
      className="hidden size-8 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-muted aria-[current=page]:text-foreground md:inline-flex"
    >
      <Bookmark className="size-4" aria-hidden />
    </Link>
  );
}

/**
 * Phones: the sections as a tab bar along the bottom edge, where a thumb
 * reaches, instead of words squeezed into the top bar. 56px tall plus
 * the home-indicator inset; the page leaves room for it (see AppShell).
 */
export function MobileTabs() {
  const section = useSection();
  const [first, second, ...rest] = useNav();
  const nav = [first, second, BOARDS, ...rest];
  const unread = useUnreadAlerts();
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
    >
      <div className="mx-auto flex h-14 max-w-[480px] items-stretch">
        {nav.map((n) => {
          const current = section === n.href;
          const Icon = n.icon;
          return (
            <Link
              key={n.href}
              href={n.href}
              aria-current={current ? "page" : undefined}
              className="group flex flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-muted-foreground outline-none transition-colors duration-150 focus-visible:bg-muted aria-[current=page]:text-foreground"
            >
              <span className="relative flex h-7 w-12 items-center justify-center rounded-full transition-[background-color,scale] duration-200 group-active:scale-90 group-aria-[current=page]:bg-primary/12 group-aria-[current=page]:text-primary">
                <Icon className="size-[18px]" aria-hidden />
                {n.href === ALERTS && unread > 0 && <span aria-hidden className="absolute top-0.5 right-3 size-2 rounded-full bg-primary ring-2 ring-background" />}
              </span>
              {n.label}
              {n.href === ALERTS && unread > 0 && <span className="sr-only">{newAlerts(unread)}</span>}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/**
 * Marks the page as scrolled (`data-scrolled` on <html>) so the top bar can sit
 * flat on the page at the top and lift onto a blurred, bordered strip once
 * content passes under it. One passive listener, one attribute; no state.
 */
export function ScrollFlag() {
  useEffect(() => {
    const root = document.documentElement;
    const update = () => root.toggleAttribute("data-scrolled", window.scrollY > 4);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => {
      window.removeEventListener("scroll", update);
      root.removeAttribute("data-scrolled");
    };
  }, []);
  return null;
}
