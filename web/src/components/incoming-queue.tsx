"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, RotateCcw, Undo2, X } from "lucide-react";
import type { Block } from "@/contracts/block";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ApprovedBar, ApproveWindow, type ApproveResult, type ApproveScope } from "@/components/incoming-approve";
import { BlockCompare, matchCut } from "@/components/block-compare";
import { FlagControl } from "@/components/flag-control";
import { pokeRetakes, RetakeProgress } from "@/components/retake-watcher";
import { PileCards, type Pile } from "@/components/pile-cards";
import { pokeReviewSteps } from "@/components/review-frame";
import { ChoiceCard, StepGuide, SubmitStep, type GuideStep } from "@/components/review-step-guide";
import { retakeWhenStep } from "@/components/retake-when";
import { pokeLaterRetakes } from "@/components/later-retakes";
import { AboutBadge, ReviewingAbout } from "@/components/review-about";
import { cn } from "@/lib/utils";
import { assetUrl } from "@/lib/data-source";
import { issueLabel } from "@/lib/review-rules";
import { asPage, isPageName, PAGE_NAMES, pageLabel, UNNAMED_TYPES, type PageName } from "@/lib/page-names";
import {
  against, count, dateOf as date, pathOf, incomingApi, IncomingApiError, INCOMING_PILES, PILE_LABEL, STATUS_WORD,
  type CaptureStatus, type IncomingAbPicture, type IncomingCut, type IncomingDetail, type IncomingOutcome, type IncomingPage, type IncomingPile, type IncomingStore, type IncomingSummary, type IncomingView, type NamedPage,
} from "@/lib/incoming";

/**
 * /review/incoming · step 1 of Blocks (lib/review-steps.ts): the staff screen where new captures wait
 * (block-review brief section 8). Nothing the harvester brings in is shown to users until a page is approved here.
 *
 * Sorted before a person looks: pages back from a retake first (their own pile while there are any), then by
 * harvest run, into three piles (problems found, AI unsure, looks clean), then by store. A page opens large: its full-page screenshot with every block cut
 * drawn over it, at desktop and mobile width, and for a recapture the version users see now beside
 * it. In that view the keyboard decides: A approve, R retake, X reject, arrows to move, Esc to close.
 * Retake and reject ask why. A block cut can be picked to hide it from the wall or fix its type
 * before approving ("approve with changes"): that is the same review a flag on the wall opens.
 */

type View = "pending" | Exclude<CaptureStatus, "pending">;
const VIEW_LABEL: Record<View, string> = { pending: "Waiting", rejected: "Rejected", retake: "Sent for a retake", approved: "Approved" };
const PILE_ABOUT: Record<IncomingPile, string> = {
  problems: "Pages where something was found: a capture rule or a person flagged one of their blocks (blank, a whole page cut as one block, an empty strip), or the page has no blocks at all. Look at these first.",
  unsure: "Pages with a block an AI review was not sure of.",
  clean: "Pages nothing was found on. An AI pass does not run on new captures yet, so this means the capture rules found nothing: spot-check a few, then approve the rest by store or by run.",
};
/** "back": the pages back from a retake, whatever their pile. */
type PileKey = IncomingPile | "back";
const PILE_CARDS: Record<PileKey, Pile<PileKey>> = {
  back: { key: "back", label: "Back from a retake", sub: "Did the retake fix the page?" },
  problems: { key: "problems", label: PILE_LABEL.problems, sub: "Something was found. Look first." },
  unsure: { key: "unsure", label: PILE_LABEL.unsure, sub: "The AI was not sure of a block." },
  clean: { key: "clean", label: PILE_LABEL.clean, sub: "Nothing found. Spot-check, approve." },
};
const BACK_ABOUT = "Pages the crawler captured again after a retake. Approve one if the retake fixed the page. Retake it again if not: after 2 tries it waits for a person in Retakes.";
const STORES = 12;
/** The run picker's value for every run: a run's own name can be empty. */
const ALL_RUNS = "\u0000all";
const PILE_ORDER: PileKey[] = ["back", "problems", "unsure", "clean"];
const daysSince = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);

export function IncomingQueue() {
  const [summary, setSummary] = useState<IncomingSummary | null>(null);
  const [view, setView] = useState<View>("pending");
  const [run, setRun] = useState<string | null>(null);
  const [pile, setPileTo] = useState<PileKey>("problems");
  // Pages back from a retake are looked at first: their pile opens by itself while there are any, until one is picked.
  const picked = useRef(false);
  const setPile = (key: PileKey) => {
    picked.current = true;
    setPileTo(key);
  };
  const [stores, setStores] = useState<IncomingStore[]>([]);
  const [total, setTotal] = useState(0);
  // Which view, pile and run the loaded stores answer; until it matches what is asked for, the list is loading.
  const [loaded, setLoaded] = useState<{ key: string; error: string | null } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  /** What was decided in this sitting, by capture: the card says so until the list is asked again. */
  const [results, setResults] = useState<Record<string, IncomingOutcome>>({});
  /** The approve window: the store or run it is open on, and what its last approval did. */
  const [approving, setApproving] = useState<ApproveScope | null>(null);
  const [approved, setApproved] = useState<ApproveResult | null>(null);
  const [attempt, setAttempt] = useState(0);

  const refreshSummary = useCallback(() => incomingApi.summary().then((s) => {
    setSummary(s);
    if (!picked.current && s.retaken > 0) setPileTo("back");
    picked.current = true;
  }, () => {}), []);
  useEffect(() => { void refreshSummary(); }, [refreshSummary]);

  const params = useCallback((offset: number) => {
    const q = new URLSearchParams({ limit: String(STORES), offset: String(offset) });
    if (view === "pending") { if (pile === "back") q.set("back", "1"); else q.set("pile", pile); if (run != null) q.set("run", run); } else q.set("status", view);
    return q;
  }, [view, pile, run]);

  const queryKey = `${view}|${pile}|${run ?? ""}|${attempt}`;
  useEffect(() => {
    let alive = true;
    incomingApi.list(params(0)).then(
      (r) => { if (alive) { setStores(r.items); setTotal(r.total); setResults({}); setLoaded({ key: queryKey, error: null }); } },
      (e: Error) => { if (alive) setLoaded({ key: queryKey, error: e.message }); },
    );
    return () => { alive = false; };
  }, [params, queryKey]);
  const loading = loaded?.key !== queryKey;
  const error = loading ? null : loaded.error;

  const more = () => incomingApi.list(params(stores.length)).then((r) => setStores((have) => [...have, ...r.items.filter((i) => !have.some((h) => h.host === i.host))]),
    (e: Error) => setLoaded({ key: queryKey, error: e.message }));

  const pages = useMemo(() => stores.flatMap((s) => s.pages), [stores]);
  const at = openId ? pages.findIndex((p) => p.id === openId) : -1;
  const move = (step: number) => { const next = pages[at + step]; if (next) setOpenId(next.id); };
  const onDecided = (outcome: IncomingOutcome) => {
    setResults((r) => ({ ...r, [outcome.id]: outcome }));
    void refreshSummary();
    pokeReviewSteps();
  };

  /** A page named by a person: on its card, its panel and any other capture of it in the list. */
  const onNamed = (named: NamedPage) => setStores((have) => have.map((s) => (s.host !== named.host ? s : {
    ...s, pages: s.pages.map((p) => (p.url === named.url ? { ...p, name: named.name, nameSource: named.source } : p)),
  })));
  const reload = () => {
    void refreshSummary();
    pokeReviewSteps();
    setAttempt((x) => x + 1);
  };

  const runs = summary?.runs ?? [];
  const shown = run == null ? summary : runs.find((r) => r.run === run) ?? null;
  // The summary lists runs oldest first; the picker lists them newest first.
  const runOptions = [{ value: ALL_RUNS, label: "All runs", count: summary?.waiting }, ...runs.toReversed().map((r) => ({ value: r.run, label: r.run || "No run", count: r.pages }))];
  /** A run picked: when it has nothing in the open pile, its first pile with pages opens, so the run never looks empty. */
  const pickRun = (value: string) => {
    const next = value === ALL_RUNS ? null : value;
    setRun(next);
    const of = next == null ? summary : runs.find((r) => r.run === next);
    const n = (key: PileKey) => (of ? (key === "back" ? of.retaken : of[key]) : 0);
    if (of && n(pile) === 0) { const first = PILE_ORDER.find((key) => n(key) > 0); if (first) setPile(first); }
  };
  const cleanHere = shown ? shown.clean : 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2 border-b">
        <div role="tablist" aria-label="Incoming" className="flex gap-5">
          {(["pending", "rejected", "retake", "approved"] as const).map((v) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
              className={cn("-mb-px h-9 border-b-2 text-[14px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                view === v ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
              {VIEW_LABEL[v]}
              {v === "pending" && summary && <span className="ml-1.5 font-mono text-[11px] tabular-nums text-muted-foreground">{summary.waiting.toLocaleString("en-GB")}</span>}
            </button>
          ))}
        </div>
      </div>

      {summary && <Waiting summary={summary} />}

      {view === "pending" ? (
        <>
          {runs.length > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] text-muted-foreground">Harvest run</span>
              <Select label="Harvest run" value={run ?? ALL_RUNS} onChange={pickRun} options={runOptions} active={run != null} triggerClassName="min-w-56" />
              <span className="text-[12px] text-muted-foreground">Newest first</span>
            </div>
          )}
          <PileCards
            label="Incoming piles"
            todo={[...((summary?.retaken ?? 0) > 0 || pile === "back" ? [PILE_CARDS.back] : []), ...INCOMING_PILES.map((p) => PILE_CARDS[p])]}
            value={pile}
            counts={shown ? { back: shown.retaken, problems: shown.problems, unsure: shown.unsure, clean: shown.clean } : null}
            onPick={setPile}
          />
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="max-w-3xl text-[13px] text-pretty text-muted-foreground">
              {pile === "back" ? BACK_ABOUT : PILE_ABOUT[pile]}{runs.length === 1 && <> Harvest run: <span className="text-foreground">{runs[0].run || "no run"}</span>.</>}
            </p>
            {pile === "clean" && cleanHere > 0 && (
              <Button size="sm" disabled={run == null && runs.length > 1} title={run == null && runs.length > 1 ? "Pick a harvest run first" : undefined}
                onClick={() => { const of = run ?? runs[0].run; setApproving({ run: of, label: of ? `run “${of}”` : "this run" }); }}>
                <Check /> Approve clean pages of {run != null || runs.length === 1 ? "this run" : "a run"}
              </Button>
            )}
          </div>
        </>
      ) : (
        <p className="max-w-3xl text-[13px] text-pretty text-muted-foreground">
          {view === "approved" ? "Pages approved in the last fortnight, newest first. Taking one down (Reject or Retake) puts the page's older approved capture back, or takes the page off the site when it has none."
            : `Pages ${view === "rejected" ? "rejected" : "sent for a retake"} in the last fortnight, newest first. None of them is shown to users. One decided by mistake can be put back in the pile.`}
        </p>
      )}
      {approved && <ApprovedBar key={approved.done[0] ?? "none"} result={approved} onUndone={reload} onClose={() => setApproved(null)} />}

      {error ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6 text-[13px]">
          <p className="text-destructive">This pile could not be loaded: {error}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((x) => x + 1)}>Try again</Button>
        </div>
      ) : loading ? (
        <p className="rounded-xl border bg-card p-10 text-center text-[14px] text-muted-foreground">Loading…</p>
      ) : stores.length === 0 ? (
        <p className="rounded-xl border bg-card p-10 text-center text-[14px] text-muted-foreground">
          {view === "pending" ? (summary?.waiting ? `Nothing in “${PILE_CARDS[pile].label}”${run != null ? " for this run" : ""}.` : "Nothing waits for approval.") : "Nothing here in the last fortnight."}
        </p>
      ) : (
        <div className="flex flex-col gap-5">
          {stores.map((s) => {
            const clean = s.pages.filter((p) => p.pile === "clean" && p.status === "pending" && !results[p.id]).length;
            return (
              <section key={s.host} aria-label={s.host} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[14px] font-semibold">{s.brand}</h2>
                  <span className="font-mono text-[12px] text-muted-foreground">{s.host}</span>
                  {s.newStore && <Chip tone="new">New store</Chip>}
                  <span className="text-[12px] text-muted-foreground">{count(s.pages.length, "page")}</span>
                  {view === "pending" && clean > 0 && (
                    <Button size="sm" variant="outline" className="ml-auto" onClick={() => setApproving({ host: s.host, label: s.host })}>
                      <Check /> Approve its clean pages
                    </Button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                  {s.pages.map((p) => <PageCard key={p.id} page={p} result={results[p.id]} onOpen={() => setOpenId(p.id)} onNamed={onNamed} />)}
                </div>
              </section>
            );
          })}
          {stores.length < total && <Button variant="outline" className="self-center" onClick={() => void more()}>Show more stores ({(total - stores.length).toLocaleString("en-GB")} left)</Button>}
        </div>
      )}

      <Dialog open={at >= 0} onClose={() => setOpenId(null)} label="Incoming page" className="h-[94dvh] w-[min(96vw,1500px)] max-w-none overflow-hidden p-0">
        {at >= 0 && (
          <Decide key={pages[at].id} page={pages[at]} result={results[pages[at].id]} position={`${at + 1} of ${pages.length}`} ends={{ first: at === 0, last: at === pages.length - 1 }}
            onMove={move} onDecided={(o) => { onDecided(o); }} onNamed={onNamed} />
        )}
      </Dialog>
      <ApproveWindow scope={approving} onClose={() => setApproving(null)} onDone={(r) => { setApproving(null); setApproved(r); reload(); }} />
    </div>
  );
}

/** How much waits and for how long: a pile nobody works is how fresh content stops reaching the site. */
function Waiting({ summary }: { summary: IncomingSummary }) {
  if (!summary.waiting && !summary.designBehind) return <p className="text-[13px] text-muted-foreground">Nothing waits for approval.</p>;
  const days = summary.oldest ? daysSince(summary.oldest) : 0;
  return (
    <div className="flex flex-col gap-1 text-[13px]">
      {summary.waiting > 0 && (
        <p className={cn(summary.overdue > 0 ? "text-destructive" : "text-muted-foreground")}>
          {count(summary.waiting, "page")} of {count(summary.runs.reduce((n, r) => n + r.stores, 0), "store")} wait for approval. The oldest has waited {count(days, "day")}
          {summary.overdue > 0 ? `; ${count(summary.overdue, "page")} for more than ${summary.overdueDays} days.` : "."} Users see none of them until they are approved.
        </p>
      )}
      {summary.designBehind > 0 && (
        <p className="text-muted-foreground">
          Design profiles and benchmarks are catching up on {count(summary.designBehind, "store")}: they rebuild by themselves a few minutes after the last approval.
        </p>
      )}
    </div>
  );
}

/**
 * The crawler's pictures of A/B test versions made in this capture, at the width shown: one row a test and block, the
 * original first. A test can change up to two blocks, each pictured in every version (src/ab-versions.ts). They are the
 * only place to check them before the page is approved; after that the A/B pages show them.
 */
function AbPictures({ pictures, vp, onVp, onBlock }: { pictures: IncomingAbPicture[]; vp: "desktop" | "mobile"; onVp: (vp: "desktop" | "mobile") => void; onBlock: (blockId: string) => void }) {
  if (!pictures.length) return null;
  const here = pictures.filter((p) => p.viewport === vp);
  const other = vp === "desktop" ? "mobile" : "desktop";
  const testIds = [...new Set(here.map((p) => p.testId))];
  const row = (p: IncomingAbPicture) => `${p.testId}/${p.blockId}`;
  const tests = [...new Set(here.map(row))].map((key) => here.filter((p) => row(p) === key).sort((a, b) => Number(b.control) - Number(a.control)));
  return (
    <section aria-label="A/B test versions" className="mb-4 flex flex-col gap-3 rounded-xl border bg-card p-3 text-[13px]">
      <div className="flex flex-col gap-0.5">
        <h3 className="font-medium">A/B test versions pictured in this capture</h3>
        <p className="text-pretty text-muted-foreground">The crawler opened each version of the test and pictured the block it changes. Check that the pictures show the change before you approve.</p>
      </div>
      {!here.length && (
        <p className="text-muted-foreground">None at {vp === "desktop" ? "web" : "mobile"} width. <button type="button" className="text-link underline-offset-4 hover:underline" onClick={() => onVp(other)}>Show the {count(pictures.length, "picture")} at {other === "desktop" ? "web" : "mobile"} width</button></p>
      )}
      {tests.map((versions) => (
        <div key={row(versions[0])} className="flex flex-col gap-2">
          <p className="text-muted-foreground">
            {testIds.length > 1 ? `Test ${testIds.indexOf(versions[0].testId) + 1} · ` : ""}{count(versions.length, "version")} · pictured on{" "}
            <button type="button" className="text-link underline-offset-4 hover:underline" onClick={() => onBlock(versions[0].blockId)}>block {versions[0].blockIndex + 1}</button>
          </p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {versions.map((p) => (
              <li key={`${p.variationId}/${p.blockId}`} className="flex min-w-0 flex-col gap-1.5">
                <p className="flex flex-wrap items-center gap-1.5"><span className="min-w-0 truncate font-medium">{p.version || "Unnamed version"}</span>{p.control && <Chip tone="quiet">Original</Chip>}{p.captured && <Chip tone="quiet">In the page below</Chip>}</p>
                <a href={assetUrl(p.src)} target="_blank" rel="noreferrer" aria-label={`Open the picture of ${p.version || "this version"} at full size`} className="block max-h-80 overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={assetUrl(p.thumb ?? p.src)} alt={`${p.version || "A version"} of the test`} width={p.w ?? undefined} height={p.h ?? undefined} loading="lazy" className="block h-auto w-full" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Chip({ tone, children }: { tone: "new" | "bad" | "quiet"; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium",
      tone === "bad" ? "bg-destructive/10 text-destructive" : tone === "new" ? "bg-primary/10 text-foreground" : "bg-muted text-muted-foreground")}>
      {children}
    </span>
  );
}

/**
 * One waiting page as a card: the top of its screenshot, what the page is, where it is from and what was found. What
 * it is can be changed right here; a press anywhere else opens the page (the button covers the card, the list of names
 * sits above it).
 */
function PageCard({ page, result, onOpen, onNamed }: { page: IncomingPage; result?: IncomingOutcome; onOpen: () => void; onNamed: (named: NamedPage) => void }) {
  const shot = page.desktop ?? page.mobile;
  const issues = [...new Set(page.findings.map((f) => issueLabel(f.issue) || "Flagged"))];
  const naming = usePageName(page, onNamed);
  return (
    <article className={cn("group relative flex flex-col overflow-hidden rounded-xl border bg-card text-left transition-colors duration-150 hover:border-foreground/30 has-[>button:focus-visible]:ring-2 has-[>button:focus-visible]:ring-ring", result && "opacity-70")}>
      <button type="button" onClick={onOpen} aria-label={`Open ${pageLabel(page)} ${pathOf(page.url)}`} className="absolute inset-0 z-10 cursor-pointer outline-none" />
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
        {shot
          // eslint-disable-next-line @next/next/no-img-element -- our own thumbnail of the page, from the image store
          ? <img src={assetUrl(shot)} alt="" loading="lazy" className="h-full w-full object-cover object-top" />
          : <span className="grid h-full place-items-center text-[12px] text-muted-foreground">No screenshot uploaded</span>}
        {result && <span className="absolute inset-x-0 bottom-0 bg-foreground/85 px-2 py-1 text-[12px] font-medium text-background">{STATUS_WORD[result.status]}</span>}
      </div>
      <div className="flex flex-col gap-1 p-2.5 text-[12px]">
        <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-1.5">
          <Select label={`What ${pathOf(page.url)} is`} value={naming.value} options={naming.options} onChange={naming.pick} className="relative z-20 max-w-full shrink-0 self-start sm:max-w-[60%] sm:self-auto" triggerClassName="px-2" />
          <span className="min-w-0 truncate font-mono text-muted-foreground sm:flex-1" title={pathOf(page.url)}>{pathOf(page.url)}</span>
        </div>
        {naming.busy && <p role="status" className="text-muted-foreground">Saving the name…</p>}
        {naming.error && <p role="alert" className="text-pretty text-destructive">Not saved: {naming.error}</p>}
        <p className="text-muted-foreground">{against(page)} · {count(page.blocks, "block")}</p>
        {(page.retaken || issues.length > 0) && (
          <p className="flex flex-wrap gap-1">
            {page.retaken && <Chip tone="new">Back from a retake</Chip>}
            {issues.map((i) => <Chip key={i} tone="bad">{i}</Chip>)}
          </p>
        )}
        {page.status !== "pending" && !result && <p className="text-muted-foreground">{STATUS_WORD[page.status]}{page.reviewedBy ? ` by ${page.reviewedBy}` : ""}{page.reviewNote ? `: ${page.reviewNote}` : ""}</p>}
        <RetakeProgress host={page.host} url={page.url} compact />
      </div>
    </article>
  );
}

/** A page's full-page screenshot with every block cut drawn over it; without an uploaded screenshot, the cuts alone, to scale. */
function Cuts({ view, width, picked, onPick }: { view: IncomingView; width: number; picked: string | null; onPick?: (cut: IncomingCut) => void }) {
  const full = view.fullHeight;
  if (!full) {
    return (
      <div className="rounded-lg border bg-muted p-6 text-center text-[13px] text-muted-foreground">
        <p>Nothing was captured at this width.</p>
        {view.missing && <p className="mx-auto mt-1 max-w-prose text-pretty">{view.missing}</p>}
      </div>
    );
  }
  return (
    <div className="relative w-full overflow-hidden rounded-lg border bg-muted" style={view.shots ? undefined : { aspectRatio: `${width} / ${full}` }}>
      {view.shots?.map((s) => (
        // eslint-disable-next-line @next/next/no-img-element -- the capture's own full-page screenshot, in its slices
        <img key={s.src} src={assetUrl(s.src)} alt="" width={s.w} height={s.h} loading="lazy" className="block h-auto w-full" />
      ))}
      {view.cuts.map((c) => {
        const bad = c.flagged || c.issue;
        return (
          <button key={c.id} type="button" disabled={!onPick} onClick={() => onPick?.(c)} title={`${c.index + 1}. ${c.type}${c.issue ? ` · ${issueLabel(c.issue)}` : ""}${c.hidden ? " · hidden from the wall" : ""}`}
            className={cn("absolute inset-x-0 border-t-2 text-left outline-none transition-colors duration-150",
              bad ? "border-destructive bg-destructive/15" : "border-primary/70 hover:bg-primary/10", c.hidden && "bg-foreground/25",
              picked === c.id && "ring-2 ring-inset ring-primary bg-primary/15")}
            style={{ top: `${(c.top / full) * 100}%`, height: `${(c.height / full) * 100}%` }}>
            <span className={cn("absolute top-0 left-0 max-w-full truncate rounded-br px-1.5 py-0.5 font-mono text-[10px] leading-4 text-background", bad ? "bg-destructive" : "bg-foreground/75")}>
              {c.index + 1} · {c.type}{c.issue ? ` · ${issueLabel(c.issue)}` : ""}{c.hidden ? " · hidden" : ""}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Why Blimp calls the page that, and what changing it does. */
const NAME_FROM = {
  person: "Named by the team. It keeps this name when it is captured again, and Blimp learns from it.",
  address: "From its address or title. Change it if it is wrong: Blimp learns from it.",
  ai: "Claude read the page. Change it if it is wrong: Blimp learns from it.",
} as const;

/** What the page is called, the names it can have, and giving it another: saved at once, for every capture of the page. */
function usePageName(page: IncomingPage, onNamed: (named: NamedPage) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (name: PageName | null) => {
    setBusy(true);
    setError(null);
    try { onNamed(await incomingApi.namePage(page, name)); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  // Without a name the page shows as its type; a type that is not one of the names (a blog) stands first in the list as itself.
  const typed = isPageName(page.type) ? page.type : UNNAMED_TYPES.includes(page.type) ? "other" : "";
  const options = [...(typed ? [] : [{ value: "", label: pageLabel({ type: page.type }) }]), ...Object.entries(PAGE_NAMES).map(([value, label]) => ({ value, label }))];
  return { value: page.name ?? typed, options, busy, error, save, pick: (v: string) => { if (!busy && isPageName(v)) void save(v); } };
}

/** The same in the opened page's panel, with why Blimp calls it that and a way back to Blimp's own name. */
function PageNamePicker({ page, onNamed }: { page: IncomingPage; onNamed: (named: NamedPage) => void }) {
  const { value, options, busy, error, save, pick } = usePageName(page, onNamed);
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border p-2.5">
      <div className="flex items-center gap-2">
        <span className="shrink-0 font-medium">This page is</span>
        <Select label="What this page is" value={value} options={options} onChange={pick} className="min-w-0 flex-1" />
      </div>
      <p className="text-[12px] text-pretty text-muted-foreground">
        {busy ? "Saving…" : page.nameSource ? NAME_FROM[page.nameSource] : UNNAMED_TYPES.includes(page.type) ? "Blimp could not tell. Pick one: it learns from it." : "From its address. Change it if it is wrong: Blimp learns from it."}
        {page.nameSource === "person" && !busy && <> <button type="button" onClick={() => void save(null)} className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">Use Blimp&apos;s own name</button></>}
      </p>
      {error && <p role="alert" className="text-[12px] text-destructive">Not saved: {error}</p>}
    </div>
  );
}

/** What to do with the page (step 1), and what taking it down needs confirmed (the server's checks, said once). */
type Choice = "approve" | "retake" | "reject";
type Warned = { codes: string[]; messages: string[] };

/**
 * One page large, with its decision as the same step-by-step guide as the other reviews: what to do (A, R or X), why,
 * when to retake (for a retake), and a Submit (or Enter) that stays grey until the needed steps are done.
 */
function Decide({ page, result, position, ends, onMove, onDecided, onNamed }: {
  page: IncomingPage; result?: IncomingOutcome; position: string; ends: { first: boolean; last: boolean }; onMove: (step: number) => void; onDecided: (o: IncomingOutcome) => void; onNamed: (named: NamedPage) => void;
}) {
  const [detail, setDetail] = useState<IncomingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vp, setVp] = useState<"desktop" | "mobile">("desktop");
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [note, setNote] = useState("");
  const [when, setWhen] = useState<"now" | "later" | null>(null);
  const [warned, setWarned] = useState<Warned | null>(null);
  const [picked, setPicked] = useState<{ cut: IncomingCut; block: Block | null } | null>(null);
  // Block by block against the live capture: at which width, which incoming block and which live block beside it.
  // Null, or another width than the one shown: the whole page.
  const [comparing, setCompare] = useState<{ vp: "desktop" | "mobile"; at: number; liveAt: number | null } | null>(null);
  const compare = comparing?.vp === vp ? comparing : null;
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const status = result?.status ?? page.status;

  const load = useCallback(() => incomingApi.detail(page.id).then(setDetail, (e: Error) => setError(e.message)), [page.id]);
  useEffect(() => { void load(); }, [load]);

  const send = useCallback(async (body: Parameters<typeof incomingApi.decide>[1]) => {
    setBusy(true);
    setError(null);
    try {
      const out = await incomingApi.decide(page.id, body);
      setChoice(null);
      setNote("");
      setWhen(null);
      setWarned(null);
      onDecided(out);
      if (out.status === "retake") ("retake" in body && body.retake === "later" ? pokeLaterRetakes : pokeRetakes)();
      void load();
    } catch (e) {
      // The capture is the one users see and has nothing to fall back to: say what taking it down does, and ask again.
      if (e instanceof IncomingApiError && e.code === "CONFIRM_REQUIRED" && (body.decision === "reject" || body.decision === "retake")) {
        setWarned({ codes: e.checks.filter((c) => c.confirm).map((c) => c.code), messages: e.checks.map((c) => c.message) });
      } else setError((e as Error).message);
    } finally { setBusy(false); }
  }, [page.id, onDecided, load]);

  // A block picked, for its flag control in the side panel (the same review a flag on the wall opens; staff may read a waiting capture's blocks).
  const choose = useCallback((cut: IncomingCut) => {
    setPicked({ cut, block: null });
    fetch(`/api/blocks/${cut.id}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((block: Block | null) => setPicked((p) => (p?.cut.id === cut.id ? { cut, block } : p)), () => {});
  }, []);
  // Incoming block `at` beside a live block: the given one, or the one most like it.
  const compareAt = useCallback((at: number, liveAt?: number | null) => {
    const cuts = detail?.[vp].cuts ?? [];
    if (!cuts[at]) return;
    setCompare({ vp, at, liveAt: liveAt !== undefined ? liveAt : matchCut(cuts, at, detail?.liveViews?.[vp].cuts ?? []) });
    choose(cuts[at]);
  }, [detail, vp, choose]);
  const stepCompare = useCallback((step: number) => { if (compare) compareAt(compare.at + step); }, [compare, compareAt]);
  const pick = (cut: IncomingCut) => compareAt(detail?.[vp].cuts.findIndex((c) => c.id === cut.id) ?? -1);
  // A live block clicked: beside the incoming block most like it.
  const pickLive = (cut: IncomingCut) => {
    const live = detail?.liveViews?.[vp].cuts ?? [];
    const liveAt = live.findIndex((c) => c.id === cut.id);
    const at = matchCut(live, liveAt, detail?.[vp].cuts ?? []);
    if (at != null) compareAt(at, liveAt);
  };

  const already = (c: Choice) => status === (c === "approve" ? "approved" : c === "reject" ? "rejected" : "retake");
  const decideTo = useCallback((c: Choice) => {
    if (busy || status === (c === "approve" ? "approved" : c === "reject" ? "rejected" : "retake")) return;
    setChoice(c);
    setWhen(null);
    setWarned(null);
    if (c !== "approve") window.setTimeout(() => noteRef.current?.focus(), 0);
  }, [busy, status]);
  const noteNeeded = choice === "retake" || choice === "reject";
  const missing: string | null =
    !choice ? "choose what happens to this page (step 1)."
    : noteNeeded && !note.trim() ? `${choice === "retake" ? "say what the crawler should do differently" : "say why it is rejected"} (step 2).`
    : choice === "retake" && !when ? "choose when to retake (step 3)."
    : null;
  const submit = useCallback(() => {
    if (busy || missing || !choice) return;
    if (choice === "approve") return void send({ decision: "approve", note: note.trim() || undefined });
    void send({ decision: choice, note: note.trim(), confirm: warned?.codes, retake: choice === "retake" && when ? when : undefined });
  }, [busy, missing, choice, note, warned, when, send]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); el.blur(); }
        // Enter in the note submits (Shift+Enter is a new line).
        else if (event.key === "Enter" && !event.shiftKey && el === noteRef.current) { event.preventDefault(); submit(); }
        return;
      }
      // The page's name is being picked: the list has the keys; closed, its button keeps the ones that open it.
      if (el?.closest('[role="listbox"]') || (el?.closest('[role="combobox"]') && ["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key))) return;
      const key = event.key.toLowerCase();
      const run = (fn: () => void) => { event.preventDefault(); fn(); };
      // Block by block, the arrows walk the blocks and Esc goes back to the whole page (not out of Incoming).
      if (compare && (key === "escape" || key.startsWith("arrow"))) {
        event.stopPropagation();
        if (key === "escape") return run(() => setCompare(null));
        return run(() => stepCompare(key === "arrowright" || key === "arrowdown" ? 1 : -1));
      }
      if (key === "a") run(() => decideTo("approve"));
      else if (key === "r") run(() => decideTo("retake"));
      else if (key === "x") run(() => decideTo("reject"));
      else if (key === "enter") run(submit);
      else if (key === "arrowright" || key === "arrowdown") run(() => onMove(1));
      else if (key === "arrowleft" || key === "arrowup") run(() => onMove(-1));
      else if (key === "w") run(() => setVp("desktop"));
      else if (key === "m") run(() => setVp("mobile"));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [decideTo, submit, onMove, compare, stepCompare]);

  const steps: GuideStep[] = [
    {
      key: "do",
      title: "What should happen to the full page?",
      state: choice ? "done" : "needed",
      hint: choice ? null : status === "approved" ? "It is shown to users now. Retake or Reject takes this capture down." : "Pick one. Nothing is saved until you press Submit.",
      body: (
        <div role="radiogroup" aria-label="What to do" className="grid gap-1.5">
          <ChoiceCard on={choice === "approve"} onClick={() => decideTo("approve")} icon={<Check />} kbd="A" title="Approve the full page" about="Show the page to users, whole." disabled={already("approve")} />
          <ChoiceCard on={choice === "retake"} onClick={() => decideTo("retake")} icon={<RotateCcw />} kbd="R" title="Retake the full page" about="The page was captured wrongly: capture all of it again." disabled={already("retake")} />
          <ChoiceCard on={choice === "reject"} onClick={() => decideTo("reject")} icon={<X />} kbd="X" title="Reject the full page" about="Not the store's page, or not worth having." disabled={already("reject")} />
        </div>
      ),
    },
    {
      key: "why",
      title: choice === "retake" ? "What should the crawler do differently?" : choice === "reject" ? "Why is it rejected?" : "Add a note",
      state: !choice ? "waiting" : noteNeeded ? (note.trim() ? "done" : "needed") : note.trim() ? "done" : "optional",
      hint: !choice ? "Do step 1 first." : noteNeeded ? "Needed: one line is enough." : "Optional.",
      body: (
        <textarea ref={noteRef} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={2} aria-label="Note"
          className={cn("w-full resize-none rounded-lg border bg-background px-2.5 py-1.5 outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring", noteNeeded && !note.trim() && "border-primary")}
          placeholder={choice === "retake" ? "The hero had not loaded" : choice === "reject" ? "A bot wall, not the store" : "Optional"} />
      ),
    },
    ...(choice === "retake" ? [retakeWhenStep({ about: "page", value: when, onChange: (w) => w !== "none" && setWhen(w), keys: false })] : []),
  ];
  const submitLabel = warned ? "Take it down anyway"
    : choice === "approve" ? "Approve the full page"
    : choice === "retake" ? (when === "later" ? "Retake the full page later" : "Retake the full page now")
    : choice === "reject" ? "Reject the full page"
    : "Submit";

  const live = detail?.liveViews?.[vp] ?? null;
  return (
    <div className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_360px] lg:grid-rows-1">
      <div className="min-h-0 overflow-y-auto p-4">
        {!detail ? <p className="p-10 text-center text-[14px] text-muted-foreground">{error ?? "Loading the page…"}</p> : compare ? (
          <BlockCompare cuts={detail[vp].cuts} liveCuts={live?.cuts ?? null} at={compare.at} liveAt={compare.liveAt} mobile={vp === "mobile"}
            incomingLabel={page.isLive || result?.live ? "This capture (live)" : status === "pending" ? `Incoming · ${date(page.capturedAt)}` : `${STATUS_WORD[status]} · ${date(page.capturedAt)}`}
            liveLabel={page.live ? `Live now · ${date(page.live.capturedAt)}` : "Live now"}
            onAt={(at) => compareAt(at)} onLiveAt={(liveAt) => compareAt(compare.at, liveAt)} onClose={() => setCompare(null)} />
        ) : (
          <>
          <AbPictures pictures={detail.abPictures} vp={vp} onVp={setVp} onBlock={(id) => { const cut = detail[vp].cuts.find((c) => c.id === id); if (cut) pick(cut); }} />
          <div className={cn("grid gap-4", live && "md:grid-cols-2")}>
            {live && (
              <figure className="flex min-w-0 flex-col gap-2">
                <figcaption className="text-[12px] font-medium text-muted-foreground">Live now · captured {date(page.live!.capturedAt)} · {count(live.cuts.length, "block")}</figcaption>
                <Cuts view={live} width={vp === "mobile" ? 390 : 1440} picked={null} onPick={pickLive} />
              </figure>
            )}
            <figure className={cn("flex min-w-0 flex-col gap-2", !live && "mx-auto w-full", !live && (vp === "mobile" ? "max-w-sm" : "max-w-4xl"))}>
              <figcaption className="text-[12px] font-medium text-muted-foreground">
                {page.isLive || result?.live ? "This capture (live)" : status === "pending" ? "Incoming" : STATUS_WORD[status]} · captured {date(page.capturedAt)} · {count(detail[vp].cuts.length, "block")}
              </figcaption>
              <Cuts view={detail[vp]} width={vp === "mobile" ? 390 : 1440} picked={picked?.cut.id ?? null} onPick={pick} />
            </figure>
          </div>
          </>
        )}
      </div>

      <aside aria-label="Decision" className="flex min-h-0 flex-col border-t bg-card text-[13px] lg:border-t-0 lg:border-l">
        <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4 pr-14">
          <Button size="icon-sm" variant="outline" aria-label="Previous page" disabled={ends.first} onClick={() => onMove(-1)}><ArrowLeft /></Button>
          <Button size="icon-sm" variant="outline" aria-label="Next page" disabled={ends.last} onClick={() => onMove(1)}><ArrowRight /></Button>
          <span className="font-mono text-[12px] tabular-nums text-muted-foreground">{position}</span>
          <div className="ml-auto flex overflow-hidden rounded-full border text-[12px]">
            {(["desktop", "mobile"] as const).map((v) => (
              <button key={v} type="button" aria-pressed={vp === v} onClick={() => setVp(v)} className={cn("h-7 px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring", vp === v ? "bg-primary/10 font-medium text-foreground" : "text-muted-foreground")}>
                {v === "desktop" ? "Web" : "Mobile"}
              </button>
            ))}
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          <div className="flex flex-col gap-1">
            <p className="flex flex-wrap items-center gap-1.5 text-[14px] font-semibold">{detail?.brand ?? page.host}{detail?.newStore && <Chip tone="new">New store</Chip>}</p>
            <p className="text-muted-foreground"><span className="text-foreground">{asPage(page)}</span> · <a href={page.url} target="_blank" rel="noreferrer" className="text-link underline-offset-4 hover:underline">{pathOf(page.url)}</a></p>
            <p className="text-muted-foreground">{against(page)}.</p>
            <p className="text-muted-foreground">Imported {date(page.importedAt)}{page.run ? ` in run “${page.run}”` : ""}; waiting {count(daysSince(page.importedAt), "day")}.</p>
          </div>

          <PageNamePicker key={page.url} page={page} onNamed={onNamed} />

          <div className="flex flex-col gap-1.5">
            <p className="font-medium">{page.findings.length ? `${PILE_LABEL[page.pile]}: ${page.findings.length}` : "Nothing was found on this page."}</p>
            {page.findings.slice(0, 8).map((f, i) => (
              <p key={f.reviewId ?? i} className="rounded-lg bg-muted px-2.5 py-1.5 text-pretty">
                <span className="font-medium">{issueLabel(f.issue) || (f.unsure ? "AI unsure" : "Flagged")}</span>{f.comment ? ` · ${f.comment}` : ""} <span className="text-muted-foreground">({f.by})</span>
              </p>
            ))}
            {page.findings.length > 8 && <p className="text-muted-foreground">And {page.findings.length - 8} more: they are in the review queue.</p>}
          </div>

          {picked && (
            <div className="flex flex-col gap-2 rounded-lg border p-2.5">
              <p className="flex items-center gap-2"><AboutBadge about="block" /><span className="font-medium">Block {picked.cut.index + 1} · {picked.cut.type}</span>
                <button type="button" aria-label="Close" className="ml-auto text-muted-foreground hover:text-foreground" onClick={() => setPicked(null)}><X className="size-4" /></button></p>
              <p className="text-pretty text-muted-foreground">The flag here is about this block only: hide it, retake it or fix its type before you approve. It stays on its page either way. If the full page is wrong, use Retake the full page below.</p>
              {picked.block ? <FlagControl block={picked.block} variant="bar" inPageReview /> : <p className="text-muted-foreground">Loading the block…</p>}
            </div>
          )}

          {result && (
            <p role="status" className="flex items-start gap-2 rounded-lg bg-muted px-2.5 py-2">
              <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"><Check className="size-3" strokeWidth={3} aria-hidden /></span>
              <span className="min-w-0 flex-1 text-pretty">{result.note}{result.status === "approved" && result.live ? " Users see it within about a minute." : ""}</span>
            </p>
          )}
          {!result && page.status !== "pending" && (
            <p className="rounded-lg bg-muted px-2.5 py-2 text-pretty">{STATUS_WORD[page.status]}{page.reviewedBy ? ` by ${page.reviewedBy}` : ""}{page.reviewedAt ? ` on ${date(page.reviewedAt)}` : ""}{page.reviewNote ? `: “${page.reviewNote}”` : "."}</p>
          )}
          {!result && <ReviewingAbout about="page">To review one block, click it in the page.</ReviewingAbout>}
          {!result && <StepGuide steps={steps} label="Decide on this page, step by step" />}
          {error && detail && <p role="alert" className="text-destructive">{error}</p>}
        </div>

        <div className="flex shrink-0 flex-col gap-2 border-t p-4">
          <RetakeProgress host={page.host} url={page.url} />
          {warned?.messages.map((w) => <p key={w} role="alert" className="rounded-lg bg-destructive/10 px-2.5 py-1.5 text-pretty text-destructive">{w}</p>)}
          {!result && <SubmitStep step={steps.length + 1} label={submitLabel} missing={missing} busy={busy} onSubmit={submit} />}
          {(status === "rejected" || status === "retake") && (
            <Button variant="ghost" size="sm" className="self-start" disabled={busy} onClick={() => void send({ decision: "reopen" })}><Undo2 /> Put back in the pile</Button>
          )}
          <p className="text-[12px] text-pretty text-muted-foreground">
            {status === "approved" ? (detail?.takedown.length ? "This is the only approved capture of the page: Reject or Retake takes the page off the site, and asks you to confirm." : "Reject or Retake takes this capture down; the page shows its older approved capture again, if it has one.")
              : "Click a block, on either side, to compare it with the live page's block by block, and to hide it from the wall or fix its type first. Arrows move; Esc closes."}
          </p>
        </div>
      </aside>
    </div>
  );
}
