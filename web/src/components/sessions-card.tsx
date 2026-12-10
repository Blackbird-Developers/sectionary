import { MonitorSmartphone } from "lucide-react";
import { signOutEverywhereAction, signOutSessionAction } from "@/app/(app)/account/actions";
import { Button } from "@/components/ui/button";
import { describeUserAgent } from "@/lib/user-agent";
import type { SessionInfo } from "@/server/accounts";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * Where the account is signed in: each browser by a coarse name (Chrome on
 * macOS) with when it signed in and was last used. Another device can be
 * signed out from here; this one by Sign out, at the top of the page.
 * "Last used" moves at most hourly (SLIDE_MS in server/accounts.ts), so it is
 * a day, not a time.
 */
export function SessionsCard({ sessions }: { sessions: SessionInfo[] }) {
  const others = sessions.filter((s) => !s.current).length;
  return (
    <section aria-labelledby="sessions-title" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div>
        <h2 id="sessions-title" className="font-heading text-[15px] font-semibold">Where you&apos;re signed in</h2>
        <p className="mt-1 text-[13px] text-muted-foreground text-pretty">
          A browser stays signed in for 30 days after you last used it. Sign out any you don&apos;t recognise.
        </p>
      </div>
      {sessions.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border">
          {sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="flex min-w-0 items-center gap-3">
                <MonitorSmartphone aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <p className="truncate text-[14px]">
                    {describeUserAgent(s.userAgent)}
                    {s.current && <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">This browser</span>}
                  </p>
                  <p className="text-[12px] text-muted-foreground">Signed in {day(s.createdAt)} · last used {day(s.lastSeenAt)}</p>
                </div>
              </div>
              {!s.current && (
                <form action={signOutSessionAction}>
                  <input type="hidden" name="id" value={s.id} />
                  <Button type="submit" variant="ghost">Sign out</Button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      <form action={signOutEverywhereAction} className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="submit" variant="outline">Sign out everywhere</Button>
        <p className="text-[13px] text-muted-foreground">
          {others > 0 ? "Every browser, this one included." : "This browser too. You will need a new code to come back."}
        </p>
      </form>
    </section>
  );
}
