"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { ShoppingCart } from "lucide-react";
import { cn } from "@/lib/utils";
import { loadPageBlocks } from "@/lib/load-blocks";
import { cartStateOf, type CartState } from "@/lib/flows";
import type { ProfilePage } from "@/lib/site-profile";

// Carts are covered for now (9 Dec 2026): the crawler never adds products to
// other stores' carts, so a cart page is an empty cart, and we do not show
// filled ones. Wherever a cart page is drawn (a flow's cart step, a store's
// page card, the page window) it sits blurred under a note, and a tap shows
// the empty cart, until the person leaves that page. A filled cart stays
// covered. The small thumbnails on Flows only blur (CartThumbVeil).

type Shown = { has: (url: string) => boolean; show: (url: string) => void };
const ShownCarts = createContext<Shown | null>(null);

/**
 * The cart pages shown on this visit to a page (a store's flow, its site
 * page), shared by everything under it: shown in the flow's strip, a cart is
 * shown in its page window too. Leaving the page forgets them, so the flow or
 * site page of the same store starts covered again.
 */
export function CartRevealScope({ children }: { children: React.ReactNode }) {
  const [urls, setUrls] = useState<ReadonlySet<string>>(() => new Set());
  const value: Shown = {
    has: (url) => urls.has(url),
    show: (url) => setUrls((now) => (now.has(url) ? now : new Set([...now, url]))),
  };
  return <ShownCarts.Provider value={value}>{children}</ShownCarts.Provider>;
}

/** Whether the person asked to see this cart page on this visit, and the way to ask. Outside a CartRevealScope, it holds for the one component. */
export function useCartShown(url: string | null): [boolean, () => void] {
  const scope = useContext(ShownCarts);
  const [own, setOwn] = useState<string | null>(null);
  if (!url) return [false, () => undefined];
  if (scope) return [scope.has(url), () => scope.show(url)];
  return [own === url, () => setOwn(url)];
}

/**
 * What a cart page shows (lib/flows.ts cartStateOf): from the page's blocks
 * when the source has them, otherwise from one request for that page's
 * blocks. Null when `page` is null. A page whose blocks cannot be had counts
 * as empty: the crawler never fills a cart.
 */
export function useCartState(host: string, page: ProfilePage | null): CartState | "loading" | null {
  const own = page ? (page.desktopBlocks.length ? page.desktopBlocks : page.mobileBlocks) : [];
  const [fetched, setFetched] = useState<{ url: string; value: CartState } | null>(null);
  const url = page?.url ?? null;
  const needsFetch = Boolean(url) && own.length === 0 && (page?.blockCount ?? 0) > 0;
  useEffect(() => {
    if (!url || !needsFetch) return;
    let alive = true;
    loadPageBlocks(host, url).then(
      ({ desktop, mobile }) => alive && setFetched({ url, value: cartStateOf(desktop.length ? desktop : mobile) }),
      () => alive && setFetched({ url, value: "empty" }),
    );
    return () => {
      alive = false;
    };
  }, [host, url, needsFetch]);
  if (!page) return null;
  if (own.length) return cartStateOf(own);
  if (!needsFetch) return "empty";
  return fetched && fetched.url === page.url ? fetched.value : "loading";
}

/**
 * The note over a covered cart: why it is hidden and, for an empty cart, that
 * a tap shows it. Drawn inside whatever the person taps (a button, a card),
 * so it is a span with nothing to press of its own.
 */
export function CartNote({ revealable = true, size = "sm" }: { revealable?: boolean; size?: "sm" | "lg" }) {
  const lg = size === "lg";
  return (
    <span className={cn("flex flex-col items-center text-center", lg ? "max-w-80 gap-3" : "max-w-52 gap-2")}>
      <span className={cn("flex items-center justify-center rounded-full bg-foreground/10 text-foreground", lg ? "size-12" : "size-9")}>
        <ShoppingCart className={lg ? "size-5" : "size-4"} />
      </span>
      <span className={cn("font-medium text-foreground text-balance", lg ? "text-[16px]" : "text-[13px] leading-snug")}>
        We aren&apos;t allowed to show filled carts
      </span>
      {revealable && (
        <span
          className={cn(
            "inline-flex items-center rounded-full bg-primary font-medium text-primary-foreground shadow-sm transition-colors duration-150 group-hover:bg-primary/85",
            lg ? "h-10 px-4 text-[14px]" : "h-8 px-3 text-[12px]",
          )}
        >
          <span className="touch:hidden">Click</span>
          <span className="hidden touch:inline">Tap</span>
          &nbsp;to show the empty cart
        </span>
      )}
    </span>
  );
}

/** The frosted layer over a covered cart, with its note centred. Fills the nearest positioned parent. */
export function CartVeil({ revealable, size, className }: { revealable?: boolean; size?: "sm" | "lg"; className?: string }) {
  return (
    <span className={cn("absolute inset-0 z-10 flex items-center justify-center bg-background/55 p-4 backdrop-blur-xl", className)}>
      <CartNote revealable={revealable} size={size} />
    </span>
  );
}

/**
 * A covered cart over a large surface (the page window): the veil as a
 * button when the cart can be shown, a plain layer when it cannot.
 */
export function CartCover({ state, onShow, className }: { state: CartState | "loading" | null; onShow: () => void; className?: string }) {
  const revealable = state !== "filled";
  if (!revealable) {
    return (
      <div role="note" className={cn("absolute inset-0 z-10", className)}>
        <CartVeil revealable={false} size="lg" />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onShow}
      aria-label="We aren't allowed to show filled carts. Show the empty cart"
      className={cn("group absolute inset-0 z-10 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", className)}
    >
      <CartVeil size="lg" />
    </button>
  );
}

/** A cart thumbnail too small for the note (Flows, related flows): frosted, with a cart in the middle. */
export function CartThumbVeil() {
  return (
    <span className="absolute inset-0 z-10 flex items-center justify-center bg-background/55 backdrop-blur-md" title="We aren't allowed to show filled carts">
      <span className="flex size-6 items-center justify-center rounded-full bg-foreground/10 text-foreground">
        <ShoppingCart className="size-3" />
      </span>
    </span>
  );
}
