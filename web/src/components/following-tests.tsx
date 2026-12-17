"use client";

// The A/B tests page's Following tab (A/B test tracking brief, "Later": an alert when a followed store starts or
// ends a test): the stores the account follows, and their alerts, the tests of those stores that went live or ended
// in the last 30 days, the latest first (GET /api/alerts). With A/B tests in its plan, each comes with its test as
// the library's list draws it; without, only that it happened, as a block's badge says. Opening the tab counts as
// looking at them, so the nav's dot goes; this visit keeps their "New" marks. Also the choice of email about these
// stores, here and on the account page (FollowEmailCard).

import { useEffect, useState } from "react";
import Link from "next/link";
import { BellRing, X } from "lucide-react";
import type { AbAlert, AbTestBlock, Alerts, FollowEmail, Follows } from "@/contracts/api";
import { day, LiveDot, TestsNote } from "@/components/block-tests";
import { StoreIcon } from "@/components/store-icon";
import { StoreLine, TestEntry } from "@/components/store-tests";
import { Select } from "@/components/ui/select";
import { ProOnly } from "@/components/view-limit";
import { useAccess } from "@/lib/account";
import { hostKey } from "@/lib/follows";
import { chooseFollowEmail, loadAlerts, markAlertsSeen, setFollowing, useFollows } from "@/lib/follows-client";
import { cn } from "@/lib/utils";

const EMAIL_OPTIONS: { value: FollowEmail; label: string }[] = [
  { value: "weekly", label: "Weekly email" },
  { value: "daily", label: "Daily email" },
  { value: "off", label: "No email" },
];
const EMAIL_NOTE: Record<FollowEmail, string> = {
  weekly: "Once a week, what started or ended at the stores you follow. No news, no email.",
  daily: "Each day there is news, what started or ended at the stores you follow.",
  off: "No email: the news waits here.",
};

export function FollowingTests({ onOpenBlock }: { onOpenBlock: (block: AbTestBlock) => void }) {
  const access = useAccess();
  const { follows, error } = useFollows(access.signedIn);
  const [answer, setAnswer] = useState<{ status: number; data: Alerts | null } | null>(null);
  // The ones that were new when the tab opened: they keep the mark for this visit, after they count as seen.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!access.signedIn) return;
    let alive = true;
    loadAlerts().then((a) => {
      if (!alive) return;
      setAnswer(a);
      setFresh(new Set((a.data?.items ?? []).filter((x) => x.fresh).map((x) => x.testId)));
      if (a.data?.unread) markAlertsSeen().catch(() => undefined);
    });
    return () => {
      alive = false;
    };
  }, [access.signedIn]);

  if (!access.ready) return <FollowingSkeleton />;
  if (!access.signedIn) {
    return (
      <Box>
        <BellRing aria-hidden className="mx-auto mb-2 size-5" />
        <p className="text-foreground">Follow stores to hear when they start or end an A/B test.</p>
        <p className="mt-1 text-[12px]">Press Follow on any store&apos;s page: the news comes here, and in an email once a week.</p>
        <Link
          href="/account?next=%2Ftests%3Fview%3Dfollowing"
          className="mt-3 inline-flex h-8 items-center rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground outline-none transition-colors duration-150 hover:bg-primary/80 focus-visible:ring-2 focus-visible:ring-ring touch:h-11"
        >
          Log in to follow stores
        </Link>
      </Box>
    );
  }

  // A store stopped on this page takes its alerts with it.
  const followed = follows ? new Set(follows.items.map((f) => hostKey(f.host))) : null;
  const data = answer?.data ?? null;
  const items = (data?.items ?? []).filter((a) => !followed || followed.has(hostKey(a.store.host)));
  // A plan with A/B tests gets each one's test; the server leaves them out for any other, and the plan as this
  // browser has it agrees (as on the library's list).
  const withTests = access.can("ab-tests") && items.some((a) => a.test !== null);

  return (
    <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
      <section aria-label="Alerts" aria-busy={!answer} className="flex min-w-0 flex-1 flex-col gap-4">
        {!answer ? (
          <AlertsSkeleton />
        ) : answer.status !== 200 || !data ? (
          <Box>Your alerts could not be loaded{answer.status ? ` (HTTP ${answer.status})` : ""}.</Box>
        ) : follows?.items.length === 0 ? (
          <Box>
            <BellRing aria-hidden className="mx-auto mb-2 size-5" />
            <p className="text-foreground">You don&apos;t follow any stores yet.</p>
            <p className="mt-1 text-[12px]">Press Follow on a store&apos;s page to hear when it starts or ends an A/B test.</p>
            <Link href="/sites" className="mt-3 inline-flex h-8 items-center rounded-lg border bg-background px-3 text-[13px] font-medium outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring dark:border-input dark:bg-input/30 touch:h-11">
              Browse sites
            </Link>
          </Box>
        ) : items.length === 0 ? (
          <Box>
            <p className="text-foreground">No test started or ended at the stores you follow in the last {data.days} days.</p>
            <p className="mt-1 text-[12px]">We read each store&apos;s testing tool once a day; news shows here once a pass finds a test going live or ending.</p>
          </Box>
        ) : (
          <>
            <p className="text-[12px] text-muted-foreground">
              {items.length === 1 ? "One test" : `${items.length.toLocaleString("en-US")} tests`} went live or ended in the last {data.days} days at the stores you follow, the latest first
              {data.total > data.items.length ? ` (the latest ${data.items.length} of ${data.total.toLocaleString("en-US")})` : ""}.
            </p>
            {!withTests && (
              <div className="rounded-lg border bg-card">
                <ProOnly title="What they test comes with Pro" signedIn next="/tests?view=following">
                  You hear when a store you follow starts or ends an A/B test. With Pro, each comes with the test itself: what it changes, where, for whom, and every version side by side. Included in the 7-day trial.
                </ProOnly>
              </div>
            )}
            <ul className="flex flex-col gap-4">
              {items.map((a) => (
                <li key={a.testId} className="flex flex-col gap-1.5">
                  <EventLine alert={a} fresh={fresh.has(a.testId)} />
                  {withTests && a.test ? (
                    <div className="flex">
                      <TestEntry test={a.test} store={a.store} open={fresh.has(a.testId)} opening={false} onOpenBlock={onOpenBlock} />
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card p-3">
                      <StoreLine store={a.store} />
                      <span className="text-[12px] text-muted-foreground sm:ml-auto">{a.event.kind === "ended" ? "Ended an A/B test" : "Started an A/B test"}</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {withTests && <TestsNote />}
          </>
        )}
      </section>
      <aside aria-label="Stores you follow" className="flex flex-col gap-3 lg:sticky lg:top-28 lg:w-[300px] lg:shrink-0">
        <FollowedStores follows={follows} error={error} />
      </aside>
    </div>
  );
}

/** What happened and when: "New · Went live 2 Dec 2026", or "Ended …". */
function EventLine({ alert, fresh }: { alert: AbAlert; fresh: boolean }) {
  const ended = alert.event.kind === "ended";
  return (
    <p className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
      {fresh && <span className="rounded-full bg-primary px-1.5 py-px font-mono text-[10px] font-semibold tracking-wider text-primary-foreground uppercase">New</span>}
      <span className="inline-flex items-center gap-1.5">
        {ended ? <span aria-hidden className="size-2 rounded-full bg-muted-foreground/50" /> : <LiveDot />}
        <span className="font-medium text-foreground">{ended ? "Ended" : "Went live"}</span> {day(alert.event.at)}
      </span>
    </p>
  );
}

/** The stores the account follows, each to its page, with how many of its tests are live and a way to stop; then the email choice. */
function FollowedStores({ follows, error }: { follows: Follows | null; error: string | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const stop = async (host: string) => {
    setBusy(host);
    setFailed(null);
    try {
      await setFollowing(host, false);
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col rounded-xl border bg-card">
      <div className="flex items-baseline justify-between gap-2 border-b px-3 py-2.5">
        <h2 className="font-heading text-[14px] font-semibold">Stores you follow</h2>
        {follows && <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{follows.items.length}</span>}
      </div>
      {!follows ? (
        error ? (
          <p className="px-3 py-3 text-[12px] text-destructive">{error}</p>
        ) : (
          <div className="flex flex-col gap-2 px-3 py-3" aria-busy="true">
            <div className="shimmer h-4 w-40 rounded bg-muted" />
            <div className="shimmer h-4 w-32 rounded bg-muted" />
          </div>
        )
      ) : follows.items.length === 0 ? (
        <p className="px-3 py-3 text-[12px] text-muted-foreground text-pretty">None yet. Follow is on every store&apos;s page, beside Save.</p>
      ) : (
        <ul className="max-h-[45vh] overflow-auto py-1">
          {follows.items.map((f) => (
            <li key={f.host} className="flex items-center gap-2 px-3 py-1">
              <Link
                href={`/sites/${encodeURIComponent(f.host)}?tab=tests`}
                className="group/f flex min-w-0 flex-1 items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11"
              >
                <StoreIcon host={f.host} brand={f.brand} size={20} className="shrink-0 rounded" />
                <span className="truncate text-[13px] font-medium underline-offset-4 group-hover/f:underline">{f.brand}</span>
              </Link>
              {f.live > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums" title={`${f.live} live A/B test${f.live === 1 ? "" : "s"}`}>
                  <LiveDot /> {f.live} live
                </span>
              )}
              <button
                type="button"
                onClick={() => stop(f.host)}
                disabled={busy !== null}
                aria-label={`Stop following ${f.brand}`}
                title={`Stop following ${f.brand}`}
                className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 touch:size-11"
              >
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {failed && <p className="px-3 pb-2 text-[12px] text-destructive">{failed}</p>}
      {follows && (
        <div className="border-t px-3 py-3">
          <FollowEmailChoice email={follows.email} />
        </div>
      )}
    </div>
  );
}

/** Weekly, daily or no email about the stores the account follows. */
function FollowEmailChoice({ email }: { email: FollowEmail }) {
  const [chosen, setChosen] = useState<FollowEmail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = chosen ?? email;
  const choose = (value: string) => {
    const next = value as FollowEmail;
    setChosen(next);
    setError(null);
    // It stays chosen here once saved: the follows read again after it say the same.
    chooseFollowEmail(next).catch((e: Error) => {
      setChosen(null);
      setError(e.message);
    });
  };
  return (
    <div className="flex flex-col gap-1.5">
      <Select label="Email about the stores you follow" value={shown} onChange={choose} options={EMAIL_OPTIONS} triggerClassName="h-8 text-[13px]" />
      <p className={cn("text-[12px] text-pretty", error ? "text-destructive" : "text-muted-foreground")}>{error ?? EMAIL_NOTE[shown]}</p>
    </div>
  );
}

/** The account page's card: the email about followed stores. Draws nothing until the follows are read (or when they can't be). */
export function FollowEmailCard() {
  const { follows } = useFollows(true);
  if (!follows) return null;
  const n = follows.items.length;
  return (
    <section aria-labelledby="emails-title" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div>
        <h2 id="emails-title" className="font-heading text-[15px] font-semibold">Emails</h2>
        <p className="mt-1 text-[13px] text-muted-foreground text-pretty">
          {n === 0 ? "You follow no stores yet: Follow is on every store's page." : `You follow ${n === 1 ? "one store" : `${n.toLocaleString("en-US")} stores`}.`}{" "}
          <Link href="/tests?view=following" className="rounded-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            See their tests
          </Link>
          . Sign-in codes always come by email.
        </p>
      </div>
      <div className="max-w-sm">
        <FollowEmailChoice email={follows.email} />
      </div>
    </section>
  );
}

function Box({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-dashed p-8 text-center text-[13px] text-muted-foreground">{children}</div>;
}

function AlertsSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-label="Loading alerts">
      <div className="shimmer h-3 w-56 rounded bg-muted" />
      <div className="shimmer h-56 rounded-xl bg-muted" />
      <div className="shimmer h-56 rounded-xl bg-muted" />
    </div>
  );
}

function FollowingSkeleton() {
  return (
    <div className="flex flex-col gap-5 lg:flex-row lg:items-start" aria-busy="true">
      <div className="min-w-0 flex-1">
        <AlertsSkeleton />
      </div>
      <div className="shimmer h-40 rounded-xl bg-muted lg:w-[300px]" />
    </div>
  );
}
