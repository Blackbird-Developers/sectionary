"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { assetUrl } from "@/lib/data-source";
import { against, BULK_PAGES, count, incomingApi, pathOf, type BulkOutcome, type IncomingPage, type IncomingStore } from "@/lib/incoming";
import { pageLabel, whyLeftOut } from "@/lib/page-names";

/**
 * Approving the clean pages of a store or of a harvest run together: every page with its picture, its address and
 * what approving it does, each with a tick. The ticked ones go live; the others stay in Incoming. Legal notices and
 * pages about the company start unticked (lib/page-names.ts whyLeftOut), with the reason on them. Afterwards the
 * screen says what happened, with an Undo (ApprovedBar).
 */
export type ApproveScope = { /** One store, or one harvest run. */ host?: string; run?: string; /** Its name on screen: "ouraring.com", "this run". */ label: string };
export type ApproveResult = BulkOutcome & {
  label: string; /** Clean pages of it that stay in Incoming. */ left: number; /** What stopped it half way, if something did. */ error: string | null;
};

/** Send pages in turns the server answers in seconds, and add the answers up. A turn that fails stops it there. */
async function inTurns(ids: string[], send: (ids: string[]) => Promise<BulkOutcome>, onProgress: (n: number) => void): Promise<BulkOutcome & { error: string | null }> {
  const sum: BulkOutcome = { done: [], live: 0, retired: 0, skipped: [] };
  for (let i = 0; i < ids.length; i += BULK_PAGES) {
    try {
      const r = await send(ids.slice(i, i + BULK_PAGES));
      sum.done.push(...r.done);
      sum.live += r.live;
      sum.retired += r.retired;
      sum.skipped.push(...r.skipped);
    } catch (e) {
      return { ...sum, error: (e as Error).message };
    }
    onProgress(Math.min(i + BULK_PAGES, ids.length));
  }
  return { ...sum, error: null };
}

/** Every clean waiting page of the store or run, not only those on the screen behind. */
async function cleanPages(scope: ApproveScope): Promise<IncomingStore[]> {
  const stores: IncomingStore[] = [];
  for (;;) {
    const q = new URLSearchParams({ pile: "clean", limit: "50", offset: String(stores.length) });
    if (scope.host) q.set("host", scope.host);
    if (scope.run != null) q.set("run", scope.run);
    const r = await incomingApi.list(q);
    // Those that start unticked last, so what goes live is together.
    stores.push(...r.items.map((s) => ({ ...s, pages: [...s.pages].sort((a, b) => Number(Boolean(whyLeftOut(a.name))) - Number(Boolean(whyLeftOut(b.name)))) })));
    if (!r.items.length || stores.length >= r.total) return stores;
  }
}

export function ApproveWindow({ scope, onClose, onDone }: { scope: ApproveScope | null; onClose: () => void; onDone: (result: ApproveResult) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={scope !== null} onClose={onClose} dismissable={!busy} label="Approve clean pages" className="h-[90dvh] w-[min(96vw,1180px)] max-w-none overflow-hidden p-0">
      {scope && <Choose key={`${scope.host ?? ""}|${scope.run ?? ""}`} scope={scope} busy={busy} onBusy={setBusy} onClose={onClose} onDone={onDone} />}
    </Dialog>
  );
}

function Choose({ scope, busy, onBusy, onClose, onDone }: { scope: ApproveScope; busy: boolean; onBusy: (busy: boolean) => void; onClose: () => void; onDone: (result: ApproveResult) => void }) {
  const [stores, setStores] = useState<IncomingStore[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [sent, setSent] = useState(0);

  useEffect(() => {
    let alive = true;
    cleanPages(scope).then(
      (found) => {
        if (!alive) return;
        setStores(found);
        setTicked(new Set(found.flatMap((s) => s.pages).filter((p) => !whyLeftOut(p.name)).map((p) => p.id)));
      },
      (e: Error) => { if (alive) setError(e.message); },
    );
    return () => { alive = false; };
  }, [scope]);

  const pages = useMemo(() => (stores ?? []).flatMap((s) => s.pages), [stores]);
  const ids = pages.filter((p) => ticked.has(p.id)).map((p) => p.id);
  const leftOut = pages.filter((p) => whyLeftOut(p.name) && !ticked.has(p.id)).length;
  const set = (which: IncomingPage[], on: boolean) => setTicked((t) => {
    const next = new Set(t);
    for (const p of which) if (on) next.add(p.id); else next.delete(p.id);
    return next;
  });

  const approve = async () => {
    onBusy(true);
    const r = await inTurns(ids, incomingApi.approvePages, setSent);
    onBusy(false);
    onDone({ ...r, label: scope.label, left: pages.length - r.done.length });
  };

  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)_auto]">
      <header className="flex flex-col gap-1 border-b px-5 py-4 pr-14">
        <h2 className="font-heading text-[17px] font-semibold tracking-[-0.01em]">Approve clean pages of {scope.label}</h2>
        <p className="max-w-3xl text-[13px] text-pretty text-muted-foreground">
          Ticked pages go live for users. The others stay in Incoming.
          {leftOut > 0 && ` ${leftOut === 1 ? "One legal or company page starts" : `${leftOut} legal or company pages start`} unticked.`}
        </p>
      </header>

      <div className="min-h-0 overflow-y-auto px-5 py-4">
        {error ? (
          <p role="alert" className="text-[13px] text-destructive">These pages could not be loaded: {error}</p>
        ) : !stores ? (
          <p className="p-10 text-center text-[13px] text-muted-foreground">Loading the pages…</p>
        ) : pages.length === 0 ? (
          <p className="p-10 text-center text-[13px] text-muted-foreground">No clean page waits here any more.</p>
        ) : (
          <div className="flex flex-col gap-6">
            {stores.map((s) => {
              const on = s.pages.filter((p) => ticked.has(p.id)).length;
              // A newer crawl's products and collections replace the store's older ones, whatever their address (migration 0046).
              const replacesKind = !s.newStore && s.pages.some((p) => ticked.has(p.id) && !p.live && !p.retaken && (p.type === "product" || p.type === "collection"));
              return (
                <section key={s.host} aria-label={s.host} className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h3 className="text-[14px] font-semibold">{s.brand}</h3>
                    <span className="font-mono text-[12px] text-muted-foreground">{s.host}</span>
                    <span className="text-[12px] text-muted-foreground">{on} of {count(s.pages.length, "page")} ticked</span>
                    <span className="ml-auto flex gap-1">
                      <Button size="sm" variant="ghost" disabled={busy || on === s.pages.length} onClick={() => set(s.pages, true)}>Tick all</Button>
                      <Button size="sm" variant="ghost" disabled={busy || on === 0} onClick={() => set(s.pages, false)}>Untick all</Button>
                    </span>
                  </div>
                  {replacesKind && (
                    <p className="text-[12px] text-pretty text-muted-foreground">New product and collection pages from a newer crawl also replace this store&apos;s older ones.</p>
                  )}
                  <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {s.pages.map((p) => <li key={p.id}><PageTick page={p} on={ticked.has(p.id)} disabled={busy} onChange={(v) => set([p], v)} /></li>)}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </div>

      <footer className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t bg-card px-5 py-3">
        <p role="status" className="mr-auto text-[13px] text-muted-foreground">
          {busy ? `Approved ${sent} of ${ids.length}…` : pages.length === 0 ? "" : ids.length === pages.length ? "Every page is ticked." : `${count(pages.length - ids.length, "page")} ${pages.length - ids.length === 1 ? "stays" : "stay"} in Incoming.`}
        </p>
        <Button variant="outline" size="lg" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button size="lg" disabled={busy || ids.length === 0} onClick={() => void approve()}>
          <Check /> {busy ? "Approving…" : ids.length === 0 ? "Approve" : `Approve ${count(ids.length, "page")}`}
        </Button>
      </footer>
    </div>
  );
}

/** One page with its tick: the whole card is the checkbox's label. */
function PageTick({ page, on, disabled, onChange }: { page: IncomingPage; on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  const shot = page.desktop ?? page.mobile;
  const why = whyLeftOut(page.name);
  return (
    <label className={cn("group relative flex h-full cursor-pointer flex-col overflow-hidden rounded-xl border bg-card transition-colors duration-150 has-focus-visible:ring-2 has-focus-visible:ring-ring",
      on ? "border-primary" : "hover:border-foreground/30", disabled && "cursor-default")}>
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="sr-only" />
      <span aria-hidden className={cn("absolute top-2 left-2 z-10 grid size-5 place-items-center rounded-md border shadow-sm transition-colors duration-150",
        on ? "border-primary bg-primary text-primary-foreground" : "border-foreground/30 bg-background")}>
        {on && <Check className="size-3.5" strokeWidth={3} />}
      </span>
      <span className={cn("block aspect-[4/3] w-full overflow-hidden bg-muted transition-opacity duration-150", !on && "opacity-50")}>
        {shot
          // eslint-disable-next-line @next/next/no-img-element -- our own thumbnail of the page, from the image store
          ? <img src={assetUrl(shot)} alt="" loading="lazy" className="h-full w-full object-cover object-top" />
          : <span className="grid h-full place-items-center text-[12px] text-muted-foreground">No screenshot uploaded</span>}
      </span>
      <span className="flex flex-col gap-0.5 p-2.5 text-[12px]">
        <span className="font-medium text-foreground">{pageLabel(page)}</span>
        <span className="truncate font-mono text-muted-foreground" title={pathOf(page.url)}>{pathOf(page.url)}</span>
        <span className="text-muted-foreground">{against(page)}</span>
        {why && <span className="mt-1 inline-flex h-5 items-center self-start rounded-full bg-muted px-2 text-[11px] font-medium text-muted-foreground">{why}</span>}
      </span>
    </label>
  );
}

/** What an approval did, with a way to take it back; then what taking it back did. */
export function ApprovedBar({ result, onUndone, onClose }: { result: ApproveResult; onUndone: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [undone, setUndone] = useState<(BulkOutcome & { error: string | null }) | null>(null);
  const undo = async () => {
    setBusy(true);
    const r = await inTurns(result.done, incomingApi.undoApprovals, () => {});
    setUndone(r);
    setBusy(false);
    onUndone();
  };
  const n = result.done.length;
  const said = undone
    ? [
      undone.done.length ? `Taken back: ${count(undone.done.length, "page")} of ${result.label} ${undone.done.length === 1 ? "waits" : "wait"} in Incoming again, and users see what they saw before.` : "Nothing was taken back.",
      undone.error && `It stopped there: ${undone.error}`,
    ]
    : [
      n ? `Approved ${count(n, "page")} of ${result.label}. ${result.live === n ? "Users see" : `${result.live} of them ${result.live === 1 ? "is" : "are"} what`} ${result.live === n ? `${n === 1 ? "it" : "them"} within about a minute.` : "users see now; a newer capture is shown for the rest."}` : "Nothing was approved.",
      result.retired > 0 && `${count(result.retired, "older page")} of the store ${result.retired === 1 ? "is" : "are"} not shown any more.`,
      result.left > 0 && `${count(result.left, "page")} ${result.left === 1 ? "stays" : "stay"} in Incoming.`,
      result.error && `It stopped there: ${result.error}`,
    ];
  const skipped = (undone ?? result).skipped;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-3 py-2 text-[13px]">
      <span aria-hidden className={cn("grid size-4 shrink-0 place-items-center rounded-full", undone || !n ? "bg-muted text-muted-foreground" : "bg-primary text-primary-foreground")}>
        {undone ? <Undo2 className="size-3" /> : <Check className="size-3" strokeWidth={3} />}
      </span>
      <p className="min-w-0 flex-1 basis-60 text-pretty">
        {said.filter(Boolean).join(" ")}
        {skipped.length > 0 && <span className="text-muted-foreground"> {count(skipped.length, "page")} left as {skipped.length === 1 ? "it was" : "they were"}: {[...new Set(skipped.map((s) => s.why))].join(" ")}</span>}
      </p>
      {!undone && n > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={() => void undo()}><Undo2 /> {busy ? "Taking back…" : "Undo"}</Button>}
      <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>Close</Button>
    </div>
  );
}
