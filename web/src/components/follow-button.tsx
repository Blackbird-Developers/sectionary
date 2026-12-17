"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BellPlus, BellRing } from "lucide-react";
import type { Follows } from "@/contracts/api";
import { Button } from "@/components/ui/button";
import { useAccess } from "@/lib/account";
import { API_MODE } from "@/lib/data-source";
import { setFollowing, useFollows } from "@/lib/follows-client";
import { openSignIn } from "@/lib/sign-in";
import { cn } from "@/lib/utils";

const EMAIL_WORD = { weekly: "weekly", daily: "daily" } as const;

/**
 * "Follow" on a store's page: hear when the store starts or ends an A/B test, on the A/B tests page's Following tab
 * and in the account's email about the stores it follows (weekly unless it chose otherwise). Any signed-in account;
 * signed out, it opens the sign-in popup. "Following" pressed again stops. A short note under it says where the news
 * will come, for a few seconds.
 */
export function FollowButton({ host, brand, className }: { host: string; brand: string; className?: string }) {
  const access = useAccess();
  const { follows } = useFollows(access.signedIn);
  const key = host.toLowerCase();
  const listed = Boolean(follows?.items.some((s) => s.host === key));
  // What the last press made it, until the account's follows are read again after it.
  const [pressed, setPressed] = useState<{ on: boolean; seen: Follows | null } | null>(null);
  const following = pressed && pressed.seen === follows ? pressed.on : listed;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<"followed" | { error: string } | null>(null);
  const [holding, setHolding] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // The note goes by itself, unless the pointer or focus is on it; an error stays until the next press or a click away.
  useEffect(() => {
    if (note !== "followed" || holding) return;
    const timer = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(timer);
  }, [note, holding]);
  useEffect(() => {
    if (!note) return;
    const away = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && setNote(null);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [note]);

  if (!API_MODE) return null;

  const press = async () => {
    if (!access.signedIn) return openSignIn({ reason: `Log in to follow ${brand} and hear when it starts or ends an A/B test.` });
    const on = !following;
    setBusy(true);
    setNote(null);
    setPressed({ on, seen: follows });
    try {
      const state = await setFollowing(host, on);
      setPressed({ on: state.following, seen: follows });
      if (state.following) setNote("followed");
    } catch (e) {
      setPressed(null);
      setNote({ error: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const email = follows && follows.email !== "off" ? EMAIL_WORD[follows.email] : null;

  return (
    <div ref={ref} className="relative">
      <Button
        variant={following ? "secondary" : "outline"}
        size="sm"
        className={className}
        aria-pressed={following}
        disabled={!access.ready || busy}
        title={following ? `Stop following ${brand}` : `Hear when ${brand} starts or ends an A/B test`}
        onClick={press}
      >
        {following ? <BellRing /> : <BellPlus />}
        {following ? "Following" : "Follow"}
      </Button>
      {note && (
        <div
          role="status"
          onPointerEnter={() => setHolding(true)}
          onPointerLeave={() => setHolding(false)}
          onFocus={() => setHolding(true)}
          onBlur={() => setHolding(false)}
          className={cn(
            "absolute top-full right-0 z-30 mt-1.5 w-72 rounded-xl border bg-popover p-3 text-[12px] text-popover-foreground shadow-xl",
            note !== "followed" && "text-destructive",
          )}
        >
          {note !== "followed" ? (
            note.error
          ) : (
            <>
              <p className="text-pretty">
                <span className="font-semibold">Following {brand}.</span> You&apos;ll see when it starts or ends an A/B test on the A/B tests page, under
                Following{email ? `, and in your ${email} email` : ""}.
              </p>
              <Link
                href="/tests?view=following"
                className="mt-2 inline-flex h-7 items-center rounded-full bg-muted px-3 text-[12px] font-medium outline-none transition-colors duration-150 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring touch:h-11"
              >
                See what you follow
              </Link>
            </>
          )}
        </div>
      )}
    </div>
  );
}
