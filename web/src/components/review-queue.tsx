"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, ExternalLink, EyeOff, RotateCcw, Tag, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RetagPicker, ReviewLine } from "@/components/flag-control";
import { cn } from "@/lib/utils";
import { assetUrl } from "@/lib/data-source";
import { labelFor, PAGE_TYPE_LABEL, shotsOf } from "@/lib/blocks";
import { ACTION_LABEL, isIssue, ISSUES, issueLabel, PAGE_ISSUES, STATUS_LABEL, type Issue } from "@/lib/review-rules";
import { reviewApi, ReviewApiError, setFlagged, setKnownType, type Neighbour, type QueueCounts, type QueueItem, type QueueSource, type ReviewListItem, type ReviewOutcome } from "@/lib/reviews";

/**
 * /review · the staff queue: one block at a time, large, between the blocks cut above and below it
 * on its page, so a bad cut shows at a glance. Everything is on the keyboard:
 *
 *   H hide from the wall · K keep (brings a hidden one back) · R retake the page
 *   T correct the type (type to search, Enter to set) · 1 to 9 what is wrong
 *   S the whole section for the store · C comment
 *   arrows move · Z undo the last decision
 *
 * A hide here only takes the block off the wall; it stays on its page. A block whose page is wrong
 * gets a page retake (the server opens one when a blank or whole-page block is hidden).
 */

/** The piles, in the order they are worked: what needs a decision first, then the two big ones to browse, then what waits for the crawler. */
const PILES: { key: QueueSource; label: string; about: string; empty: string }[] = [
  {
    key: "open", label: "Flagged",
    about: "Blocks someone flagged with “Flag only” and left on the wall for a decision. Hide it, keep it, or send its page for a retake.",
    empty: "No flags are waiting for a decision.",
  },
  {
    key: "ai-unsure", label: "AI unsure",
    about: "Blocks an AI review scored in the middle or passed to a person, that nobody has looked at since.",
    empty: "Nothing an AI review was unsure of.",
  },
  {
    key: "unreviewed", label: "Not yet reviewed",
    about: "Every block on the public wall that has no review yet, in the wall’s own order. Nothing is wrong with them: this is for working through the wall when you want to clean it.",
    empty: "Every block on the wall has been reviewed.",
  },
  {
    key: "hidden", label: "Hidden",
    about: "Blocks already hidden from the wall, newest first. Most were hidden by the AI review of 26 November. They are still on their store’s page; K brings one back to the wall. Set “Reviewed by” to AI to see only what the AI hid.",
    empty: "Nothing is hidden from the wall.",
  },
  {
    key: "retakes", label: "Retakes waiting",
    about: "Pages asked to be captured again. It goes up when you press Retake page, or hide a block as Blank, Whole page or Cut mid-section. A plain hide or a flag does not add to it.",
    empty: "No page retakes are waiting.",
  },
];
const PAGE_TYPES = ["home", "collection", "product", "cart"];
const BATCH = 20;

type Filters = { host: string; page: string; block: string; issue: string; vp: string; by: string };
const NO_FILTERS: Filters = { host: "", page: "", block: "", issue: "", vp: "", by: "" };
type Kind = "hide" | "keep" | "retake" | "retag";
/** A block's type and style tags as the queue shows them: what a retag changes, and what its undo puts back. */
type Tagging = Pick<QueueItem, "type" | "blockType" | "tags" | "tagSource">;
/** What a decision did to a queue entry, kept so Z can take it back. */
type Result = { text: string; reviewId: string; to: "open" | "rejected"; before?: Tagging };
type Entry = QueueItem & { result?: Result };

const keyOfEntry = (e: QueueItem) => `${e.block.id}:${e.reviewId ?? ""}`;
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

export function ReviewQueue() {
  const [tab, setTab] = useState<"queue" | "mine">("queue");
  return (
    <div className="flex flex-col gap-3 py-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="font-heading text-[20px] font-extrabold tracking-[-0.03em]">Review blocks</h1>
        <div role="tablist" aria-label="Review" className="flex gap-1">
          {(["queue", "mine"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cn(
                "h-8 rounded-full px-3 text-[13px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                tab === t ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t === "queue" ? "Queue" : "My reviews"}
            </button>
          ))}
        </div>
        <Link href="/review/lessons" className="ml-auto rounded-sm text-[13px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          What the learner has learned
        </Link>
      </div>
      {tab === "queue" ? <Queue /> : <MyReviews />}
    </div>
  );
}

function Queue() {
  const [source, setSource] = useState<QueueSource>("open");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<QueueCounts | null>(null);
  // Asked again when a pile or filter loads, or by hand after an error.
  const [attempt, setAttempt] = useState(0);
  const [at, setAt] = useState(0);
  // Which pile and filters the loaded entries answer; until it matches what is asked for, the queue is loading.
  const [loaded, setLoaded] = useState<{ key: string; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);

  const queryKey = `${source}|${JSON.stringify(filters)}|${attempt}`;

  // The numbers on the pills: their own small request, on arrival and a moment after each decision,
  // so they never wait for a page of blocks. A failure keeps the numbers already shown.
  const countsTimer = useRef(0);
  const refreshCounts = useCallback((after = 0) => {
    window.clearTimeout(countsTimer.current);
    countsTimer.current = window.setTimeout(() => void reviewApi.counts().then(setCounts, () => {}), after);
  }, []);
  useEffect(() => {
    refreshCounts();
    return () => window.clearTimeout(countsTimer.current);
  }, [refreshCounts]);
  const query = useCallback(
    (offset: number) => {
      const params = new URLSearchParams({ source, limit: String(BATCH), offset: String(offset) });
      for (const [key, value] of Object.entries(filters)) if (value.trim()) params.set(key, value.trim());
      return reviewApi.queue(params);
    },
    [source, filters],
  );
  const loading = loaded?.key !== queryKey;
  const error = loading ? null : (loaded?.error ?? null);

  // A new pile or filter: start again from its first block.
  useEffect(() => {
    let alive = true;
    query(0).then(
      (r) => {
        if (!alive) return;
        setEntries(r.items);
        setTotal(r.total);
        setAt(0);
        setLast(null);
        setNotice(null);
        setLoaded({ key: queryKey });
      },
      (e: Error) => alive && setLoaded({ key: queryKey, error: e.message }),
    );
    return () => {
      alive = false;
    };
  }, [query, queryKey]);

  // Near the end of what is loaded: fetch the next blocks. A decided block has left its pile on the
  // server, so the next ones start after those still undecided here.
  const fetching = useRef(false);
  useEffect(() => {
    if (loading || fetching.current || entries.length === 0 || at < entries.length - 3) return;
    const decided = entries.filter((e) => e.result).length;
    if (entries.length - decided >= total - decided) return;
    fetching.current = true;
    query(entries.length - decided)
      .then((r) => {
        setTotal(r.total + decided);
        setEntries((have) => {
          const seen = new Set(have.map(keyOfEntry));
          return [...have, ...r.items.filter((i) => !seen.has(keyOfEntry(i)))];
        });
      })
      .catch(() => {})
      .finally(() => {
        fetching.current = false;
      });
  }, [at, entries, total, loading, query]);

  const entry = loading ? undefined : entries[at];
  const entryKey = entry ? keyOfEntry(entry) : null;

  const move = useCallback((by: number) => setAt((i) => Math.min(Math.max(i + by, 0), Math.max(entries.length - 1, 0))), [entries.length]);
  const patch = (key: string, change: Partial<Entry>) => setEntries((all) => all.map((e) => (keyOfEntry(e) === key ? { ...e, ...change } : e)));

  const decided = (key: string, result: Result, out: ReviewOutcome, blockId: string, now?: Tagging) => {
    patch(key, { result, hidden: out.hidden, ...now });
    if (now) setKnownType(blockId, now.type);
    setFlagged(blockId, out.review.status === "open" || Boolean(out.retake));
    setLast(key);
    setNotice(null);
    refreshCounts(600);
    move(1);
  };

  const undo = useCallback(async () => {
    const target = entries.find((e) => keyOfEntry(e) === last);
    if (!target?.result || busy) return;
    setBusy(true);
    try {
      const out = await reviewApi.decide(target.result.reviewId, { decision: "undo", to: target.result.to });
      patch(keyOfEntry(target), { result: undefined, hidden: out.hidden, ...target.result.before });
      if (target.result.before) setKnownType(target.block.id, target.result.before.type);
      setFlagged(target.block.id, out.review.status === "open");
      setAt(entries.indexOf(target));
      setLast(null);
      setNotice("Undone.");
      refreshCounts(600);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [entries, last, busy, refreshCounts]);

  const pile = PILES.find((p) => p.key === source)!;
  const filtered = Object.values(filters).some((v) => v.trim());

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {PILES.map((p) => (
          <button
            key={p.key}
            type="button"
            aria-pressed={source === p.key}
            onClick={() => setSource(p.key)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
              source === p.key ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {p.label}
            {counts && <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{counts[p.key].toLocaleString("en-GB")}</span>}
          </button>
        ))}
      </div>
      <p className="max-w-3xl text-[13px] text-pretty text-muted-foreground">{pile.about}</p>
      {/* Keyed by the filters in force: the fields start again from them when they change (Clear). */}
      <FilterBar key={JSON.stringify(filters)} filters={filters} onChange={setFilters} noReview={source === "unreviewed"} />

      {error ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6 text-[13px]">
          <p className="text-destructive">This pile could not be loaded: {error}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : loading ? (
        <div className="shimmer h-[60dvh] rounded-xl border bg-muted" aria-busy />
      ) : !entry || !entryKey ? (
        <p className="rounded-xl border bg-card p-10 text-center text-[14px] text-muted-foreground">{filtered ? "No blocks match these filters." : pile.empty}</p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_360px]">
          <Stage key={`stage:${entryKey}`} item={entry} />
          {/* Keyed by the block: each one starts with its own flag's issue and an empty comment. */}
          <Decision
            key={entryKey}
            entry={entry}
            entryKey={entryKey}
            position={`${at + 1} / ${Math.max(total, entries.length).toLocaleString("en-GB")}`}
            ends={{ first: at === 0, last: at >= entries.length - 1 }}
            busy={busy}
            setBusy={setBusy}
            notice={notice}
            canUndo={Boolean(last)}
            onMove={move}
            onDecided={decided}
            onUndo={undo}
          />
        </div>
      )}
    </>
  );
}

/** The side of the queue where one block is decided, and the keyboard for all of it. */
function Decision({
  entry, entryKey, position, ends, busy, setBusy, notice, canUndo, onMove, onDecided, onUndo,
}: {
  entry: Entry;
  entryKey: string;
  position: string;
  ends: { first: boolean; last: boolean };
  busy: boolean;
  setBusy: (busy: boolean) => void;
  /** What the queue has to say (an undo, an error from it). */
  notice: string | null;
  canUndo: boolean;
  onMove: (by: number) => void;
  onDecided: (key: string, result: Result, out: ReviewOutcome, blockId: string, now?: Tagging) => void;
  onUndo: () => void;
}) {
  /** The review this entry is in the queue for, while it still waits for a decision. */
  const waiting = useMemo(() => entry.reviews.find((r) => r.id === entry.reviewId && (r.status === "open" || r.status === "needs_person")) ?? null, [entry]);
  const [issue, setIssue] = useState<Issue | null>(waiting && isIssue(waiting.issue) ? waiting.issue : null);
  const [comment, setComment] = useState("");
  const [section, setSection] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  // A hide that needs an "anyway": pressing H again confirms it.
  const [confirm, setConfirm] = useState<{ codes: string[]; message: string } | null>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  // T: the type picker takes the place of the issues until a type is set or Escape leaves it.
  const [retagging, setRetagging] = useState(false);

  /** Set the block's type by hand: on its waiting review when there is one, as a review of its own otherwise. */
  const retag = useCallback(
    async (type: string, tags: string[] | undefined) => {
      if (busy || entry.result) return;
      const note = comment.trim() || undefined;
      const before: Tagging = { type: entry.type, blockType: entry.blockType, tags: entry.tags, tagSource: entry.tagSource };
      const now: Tagging = { type, blockType: type, tags: tags ?? entry.tags, tagSource: "manual" };
      setBusy(true);
      setHint(null);
      try {
        if (waiting && waiting.action !== "retake") {
          const out = await reviewApi.decide(waiting.id, { decision: "retag", type, tags, note });
          onDecided(entryKey, { text: textOf(out), reviewId: waiting.id, to: "open", before }, out, entry.block.id, now);
        } else {
          const out = await reviewApi.create({ blockId: entry.block.id, action: "retag", type, tags, issue: issue ?? undefined, comment: note });
          onDecided(entryKey, { text: textOf(out), reviewId: out.review.id, to: "rejected", before }, out, entry.block.id, now);
        }
      } catch (e) {
        setHint((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [entry, entryKey, busy, setBusy, waiting, comment, issue, onDecided],
  );

  const act = useCallback(
    async (kind: Exclude<Kind, "retag">) => {
      if (busy) return;
      if (entry.result) return setHint("Already decided. Z takes it back.");
      const chosen = issue ?? (waiting && isIssue(waiting.issue) ? waiting.issue : null);
      const note = comment.trim() || undefined;
      const decideIt = waiting && !(waiting.action === "retake" && kind === "hide");
      if (waiting?.action === "retake" && kind === "retake") return setHint("This page is already waiting for a retake.");
      // An agent's own issue label stands for a hide of its flag; anything a person starts needs one from the list.
      if (kind !== "keep" && !chosen && !(decideIt && kind === "hide" && waiting?.issue)) return setHint("Say what is wrong first: 1 to 9.");
      if (chosen === "other" && !note && !waiting?.comment && kind !== "keep") return setHint('"Other" needs a comment: press C.');
      const confirmed = confirm && kind === "hide" ? confirm.codes : undefined;
      setBusy(true);
      setHint(null);
      try {
        if (decideIt && waiting) {
          const out = await reviewApi.decide(waiting.id, { decision: kind, issue: issue ?? undefined, note, scope: section ? "section" : undefined, confirm: confirmed });
          onDecided(entryKey, { text: textOf(out), reviewId: waiting.id, to: "open" }, out, entry.block.id);
        } else {
          const out = await reviewApi.create({ blockId: entry.block.id, action: kind, issue: chosen, comment: note, scope: kind === "hide" && section ? "section" : undefined, confirm: confirmed });
          onDecided(entryKey, { text: textOf(out), reviewId: out.review.id, to: "rejected" }, out, entry.block.id);
        }
      } catch (e) {
        if (e instanceof ReviewApiError && e.code === "CONFIRM_REQUIRED") {
          const needed = e.checks.filter((c) => c.confirm);
          setConfirm({ codes: needed.map((c) => c.code), message: needed.map((c) => c.message).join(" ") });
        } else setHint((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [entry, entryKey, busy, setBusy, issue, waiting, comment, section, confirm, onDecided],
  );

  // The keyboard, but not while typing a comment or a filter.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) {
        if (event.key === "Escape") target.blur();
        return;
      }
      const key = event.key.toLowerCase();
      const run = (job: () => void) => {
        event.preventDefault();
        job();
      };
      if (key === "h") run(() => void act("hide"));
      else if (key === "k") run(() => void act("keep"));
      else if (key === "r") run(() => void act("retake"));
      else if (key === "t") run(() => !entry.result && setRetagging(true));
      else if (key === "z") run(onUndo);
      else if (key === "s") run(() => setSection((on) => !on));
      else if (key === "c") run(() => commentRef.current?.focus());
      else if (key === "arrowright" || key === "arrowdown") run(() => onMove(1));
      else if (key === "arrowleft" || key === "arrowup") run(() => onMove(-1));
      else if (/^[1-9]$/.test(key)) run(() => setIssue(ISSUES[Number(key) - 1].key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [act, onUndo, onMove, entry.result]);

  return (
    <aside aria-label="Decision" className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-[13px] lg:max-h-[calc(100dvh-12.5rem)] lg:overflow-y-auto">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[12px] tabular-nums text-muted-foreground">{position}</span>
        <div className="flex gap-1">
          <Button size="icon-sm" variant="outline" aria-label="Previous block" disabled={ends.first} onClick={() => onMove(-1)}>
            <ArrowLeft />
          </Button>
          <Button size="icon-sm" variant="outline" aria-label="Next block" disabled={ends.last} onClick={() => onMove(1)}>
            <ArrowRight />
          </Button>
        </div>
      </div>

      <About item={entry} />

      {entry.result ? (
        <p role="status" className="flex items-start gap-2 rounded-lg bg-muted px-2.5 py-2">
          <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-3" strokeWidth={3} aria-hidden />
          </span>
          <span className="min-w-0 flex-1 text-pretty">{entry.result.text}</span>
        </p>
      ) : retagging ? (
        <Suspense fallback={<p className="text-[12px] text-muted-foreground">Loading the block types…</p>}>
          <RetagPicker
            current={waiting?.proposedType ?? entry.blockType}
            tags={waiting?.proposedTags ?? entry.tags}
            busy={busy}
            onPick={(type, tags) => void retag(type, tags)}
            onCancel={() => setRetagging(false)}
          />
        </Suspense>
      ) : (
        <>
          {waiting?.action === "retag" && waiting.proposedType && (
            <p className="rounded-lg bg-muted px-2.5 py-1.5 text-[12px] text-pretty">
              {waiting.reviewer.label} suggests the type <span className="font-medium">{labelFor(waiting.proposedType)}</span>. <Kbd>T</Kbd> then Enter sets it; <Kbd>K</Kbd> leaves the type as it is.
            </p>
          )}
          <fieldset>
            <legend className="mb-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">What is wrong</legend>
            <div className="grid grid-cols-2 gap-1">
              {ISSUES.map((i, n) => (
                <button
                  key={i.key}
                  type="button"
                  title={i.hint}
                  aria-pressed={issue === i.key}
                  onClick={() => setIssue(issue === i.key ? null : i.key)}
                  className={cn(
                    "flex h-8 items-center gap-2 rounded-lg border px-2 text-left text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring touch:h-10",
                    issue === i.key ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                  )}
                >
                  <Kbd on={issue === i.key}>{n + 1}</Kbd>
                  <span className="truncate">{i.label}</span>
                </button>
              ))}
            </div>
          </fieldset>
          {/* shrink-0: the panel scrolls when it is taller than the window. Without it this column squeezed the box to a sliver with a scrollbar. */}
          <label className="flex shrink-0 flex-col gap-1.5">
            <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
              Comment <Kbd>C</Kbd>
            </span>
            <textarea
              ref={commentRef}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={2}
              maxLength={2000}
              placeholder={issue === "other" ? "Say what is wrong (needed with Other)" : "Optional"}
              className="min-h-14 w-full shrink-0 resize-none rounded-lg border bg-background px-2.5 py-1.5 leading-snug outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
            />
          </label>
          <label className="flex items-start gap-2 text-[12px] text-muted-foreground">
            <input type="checkbox" checked={section} onChange={(e) => setSection(e.target.checked)} className="mt-0.5 accent-[var(--primary)]" />
            <span className="text-pretty">
              <Kbd>S</Kbd> Hide every {labelFor(entry.type).toLowerCase()} block of {entry.block.host} ({entry.block.viewport === "mobile" ? "mobile" : "web"})
            </span>
          </label>
          {issue && PAGE_ISSUES.includes(issue) && (
            <p className="rounded-lg bg-muted px-2.5 py-1.5 text-[12px] text-pretty">
              {issueLabel(issue)} usually means the page was captured wrongly. A retake is the fix; hiding also opens one.
            </p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" disabled={busy} onClick={() => act("hide")}>
              <EyeOff /> {confirm ? "Hide anyway" : "Hide"} <Kbd on>H</Kbd>
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("keep")}>
              <Check /> {entry.hidden ? "Bring back" : "Keep"} <Kbd>K</Kbd>
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("retake")}>
              <RotateCcw /> Retake page <Kbd>R</Kbd>
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setRetagging(true)}>
              <Tag /> Correct type <Kbd>T</Kbd>
            </Button>
          </div>
        </>
      )}
      {confirm && !entry.result && <p className="text-[12px] text-pretty text-destructive">{confirm.message} Press H again to hide it anyway.</p>}
      {(hint ?? notice) && (
        <p role="status" className="text-[12px] text-pretty text-muted-foreground">
          {hint ?? notice}
        </p>
      )}
      <Button size="sm" variant="ghost" className="self-start" disabled={busy || !canUndo} onClick={onUndo}>
        <Undo2 /> Undo last <Kbd>Z</Kbd>
      </Button>

      {entry.reviews.length > 0 && (
        <ul className="flex flex-col gap-2 border-t pt-3">
          {entry.reviews.map((r) => (
            <li key={r.id} className="text-[12px] leading-snug">
              <ReviewLine review={r} />
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

const textOf = (out: ReviewOutcome) => {
  const base = out.review.status === "open" ? (out.review.action === "retake" ? "Page retake requested." : "Left open.") : (out.review.resolutionNote ?? "Done.");
  return out.retake && out.review.action !== "retake" ? `${base} A page retake was opened.` : base;
};

function Kbd({ children, on }: { children: React.ReactNode; on?: boolean }) {
  return (
    <kbd className={cn("inline-grid h-4 min-w-4 place-items-center rounded px-1 font-mono text-[10px] leading-none", on ? "bg-primary-foreground/20" : "bg-muted text-muted-foreground")}>
      {children}
    </kbd>
  );
}

function FilterBar({ filters, onChange, noReview }: { filters: Filters; onChange: (f: Filters) => void; /** The pile has no reviews to filter by (not yet reviewed). */ noReview: boolean }) {
  // Text filters apply on Enter or when the field is left, so the queue does not reload on every letter.
  const [draft, setDraft] = useState(filters);
  const commit = () => (draft.host !== filters.host || draft.block !== filters.block) && onChange({ ...filters, host: draft.host, block: draft.block });
  const field = "h-8 rounded-lg border bg-background px-2.5 text-[12px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";
  const text = (key: "host" | "block", placeholder: string) => (
    <input
      value={draft[key]}
      onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
      placeholder={placeholder}
      aria-label={placeholder}
      className={cn(field, "w-44")}
    />
  );
  const select = (key: "page" | "issue" | "vp" | "by", label: string, options: [string, string][]) => (
    <select value={filters[key]} onChange={(e) => onChange({ ...filters, [key]: e.target.value })} aria-label={label} className={field}>
      <option value="">{label}</option>
      {options.map(([value, name]) => (
        <option key={value} value={value}>
          {name}
        </option>
      ))}
    </select>
  );
  const any = Object.values(filters).some((v) => v);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {text("host", "Store (host)")}
      {select("page", "Any page type", PAGE_TYPES.map((p) => [p, PAGE_TYPE_LABEL[p] ?? p]))}
      {text("block", "Block type")}
      {!noReview && select("issue", "Any issue", ISSUES.map((i) => [i.key, i.label]))}
      {!noReview && select("by", "Reviewed by anyone", [["agent", "Reviewed by AI"], ["person", "Reviewed by people"]])}
      {select("vp", "Web and mobile", [["desktop", "Web"], ["mobile", "Mobile"]])}
      {any && (
        <Button size="sm" variant="ghost" onClick={() => onChange(NO_FILTERS)}>
          Clear
        </Button>
      )}
    </div>
  );
}

/** Which store and page, how big, and where it sits on the wall now. */
function About({ item }: { item: Entry }) {
  const b = item.block;
  const screen = b.viewport === "mobile" ? 812 : 900;
  // The same thresholds the capture-time rules start from: far taller than the screen, or a strip.
  const shape = b.h > screen * 3 ? "Taller than three screens" : b.h < 40 ? "Under 40px tall" : null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link href={`/sites/${encodeURIComponent(b.host)}`} className="rounded-sm font-heading text-[15px] font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          {b.host}
        </Link>
        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", item.hidden ? "bg-amber-400/25 text-foreground" : "bg-muted text-muted-foreground")}>
          {item.hidden ? "Hidden from the wall" : "On its page"}
        </span>
      </div>
      <p>
        <span className="font-medium">{labelFor(item.type)}</span>
        <span className="text-muted-foreground">
          {item.tagSource === "manual" ? " · type set by hand" : item.blockType ? " · type from the tagger" : " · not tagged yet"}
          {item.tags.length > 0 && ` · ${item.tags.join(", ")}`}
        </span>
      </p>
      <p className="text-muted-foreground">
        {PAGE_TYPE_LABEL[b.pageType] ?? b.pageType} page · {b.viewport === "mobile" ? "Mobile" : "Web"}{" "}
        <span className="font-mono text-[12px] tabular-nums">
          {b.w}×{b.h}
        </span>
      </p>
      <p className="text-muted-foreground">
        Block {item.page.at} of {item.page.of} on the page{item.capturedAt ? ` · captured ${day(item.capturedAt)}` : ""}
      </p>
      {shape && <p className="font-medium text-amber-700 dark:text-amber-400">{shape}</p>}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
        <a href={b.pageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Source page <ExternalLink className="size-3" aria-hidden />
        </a>
        <a href={`/?open=${encodeURIComponent(b.id)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Open the block <ExternalLink className="size-3" aria-hidden />
        </a>
      </div>
    </div>
  );
}

/** The block at the width it was captured, between a strip of the block above and of the one below. */
function Stage({ item }: { item: Entry }) {
  const b = item.block;
  const shots = shotsOf(b);
  return (
    <div className="overflow-auto rounded-xl border bg-muted/40 p-4 [scrollbar-width:thin] lg:h-[calc(100dvh-12.5rem)]">
      <div className="mx-auto flex flex-col gap-1.5" style={{ maxWidth: b.w }}>
        <Strip block={item.page.above} side="above" />
        <div className="overflow-hidden rounded-md ring-2 ring-primary" style={{ background: b.bg }}>
          {b.src ? (
            shots.map((shot, n) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={shot.src} src={assetUrl(shot.src)} alt={n === 0 ? `${labelFor(item.type)} block from ${b.host}` : ""} width={shot.w} height={shot.h} decoding="async" className="block h-auto w-full" />
            ))
          ) : (
            <p className="p-8 text-center text-[13px] text-muted-foreground">No screenshot was stored for this block.</p>
          )}
        </div>
        <Strip block={item.page.below} side="below" />
      </div>
    </div>
  );
}

/** The edge of a neighbouring block that touches the reviewed one: the bottom of the one above, the top of the one below. */
function Strip({ block, side }: { block: Neighbour | null; side: "above" | "below" }) {
  if (!block) return <p className="py-1 text-center font-mono text-[10px] tracking-wider text-muted-foreground uppercase">{side === "above" ? "Top of the page" : "End of the page"}</p>;
  const src = block.thumb ?? block.src;
  return (
    <div className="relative h-20 overflow-hidden rounded-md opacity-60" style={{ background: block.bg }}>
      {src && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={assetUrl(src)} alt="" loading="lazy" decoding="async" className={cn("block h-full w-full object-cover", side === "above" ? "object-bottom" : "object-top")} />
      )}
      <span className="absolute top-1.5 left-1.5 rounded bg-background/90 px-1.5 py-0.5 font-mono text-[10px] tracking-wider uppercase">
        {side}: {labelFor(block.type)}
      </span>
    </div>
  );
}

/** The signed-in reviewer's own reviews, newest first, each with its status and what was done about it. */
function MyReviews() {
  const [list, setList] = useState<{ items: ReviewListItem[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    reviewApi.mine().then((r) => alive && setList(r), (e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);
  if (error) return <p className="rounded-xl border bg-card p-6 text-[13px] text-destructive">{error}</p>;
  if (!list) return <div className="shimmer h-40 rounded-xl border bg-muted" aria-busy />;
  if (list.items.length === 0) return <p className="rounded-xl border bg-card p-10 text-center text-[14px] text-muted-foreground">You have not reviewed a block yet.</p>;
  return (
    <ul className="flex flex-col divide-y rounded-xl border bg-card">
      {list.items.map(({ review: r, shot, hidden }) => (
        <li key={r.id} className="flex items-start gap-3 p-3 text-[13px]">
          <div className="h-14 w-24 shrink-0 overflow-hidden rounded-md border" style={{ background: shot?.bg }}>
            {shot && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={assetUrl(shot.thumb ?? shot.src)} alt="" loading="lazy" decoding="async" className="block h-full w-full object-cover object-top" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate">
              <span className="font-medium">{ACTION_LABEL[r.action]}</span>
              {r.issue && <span> · {issueLabel(r.issue)}</span>}
              <span className="text-muted-foreground">
                {" "}
                · {r.key.host} · {labelFor(r.key.type)} · {day(r.createdAt)}
              </span>
            </p>
            {r.comment && <p className="truncate text-muted-foreground">“{r.comment}”</p>}
            <p className="text-pretty text-muted-foreground">
              {r.resolutionNote ?? (r.action === "retake" ? "Waiting for the crawler." : "Waiting for a decision.")}
              {r.resolvedBy && r.resolvedBy !== r.reviewer.label ? ` (${r.resolvedBy})` : ""}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", r.status === "open" || r.status === "needs_person" ? "bg-amber-400/25" : "bg-muted text-muted-foreground")}>
              {STATUS_LABEL[r.status]}
            </span>
            {r.blockId ? (
              <a href={`/?open=${encodeURIComponent(r.blockId)}`} target="_blank" rel="noopener noreferrer" className="text-[12px] text-link underline-offset-4 hover:underline">
                {hidden ? "Hidden · open" : "Open"}
              </a>
            ) : (
              <span className="text-[12px] text-muted-foreground">Recaptured</span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
