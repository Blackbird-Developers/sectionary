"use client";

import { useMemo, useState } from "react";
import { Check, ExternalLink, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { pokeReviewSteps } from "@/components/review-frame";
import { cn } from "@/lib/utils";
import {
  AB_FILTER_LABELS, AB_FILTERS, AB_REASONS, AB_REVIEW_LIMITS, abReviewApi, countsOf, inPile, statusOf,
  type AbFilter, type AbReason, type AbReviewAnswer, type AbReviewList, type AbReviewTest,
} from "@/lib/ab-review";

const FIELD =
  "w-full rounded-lg border bg-background px-2.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? "the home page" : u.pathname;
  } catch {
    return url;
  }
};

/**
 * /review/ab (lib/ab-review.ts): every live A/B test of our stores, store by store. Each test says in short what it
 * changes and links to each version; the reviewer answers Can picture (which page, and where on it), Can't picture
 * (why) or Skip, and the next test to decide comes up. A test answered while a pile is open stays where it is until
 * another pile is picked, so the list never jumps under the reader.
 */
export function AbReviewBoard({ initial }: { initial: AbReviewList }) {
  const [stores, setStores] = useState(initial.stores);
  const [pile, setPile] = useState<AbFilter>("open");
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const tests = useMemo(() => stores.flatMap((s) => s.tests), [stores]);
  const counts = useMemo(() => countsOf(tests), [tests]);
  const shown = stores.map((s) => ({ ...s, tests: s.tests.filter((t) => kept.has(t.id) || inPile(t, pile)) })).filter((s) => s.tests.length);

  const choose = (p: AbFilter) => {
    setPile(p);
    setKept(new Set());
  };

  const answered = (test: AbReviewTest, answer: AbReviewAnswer | null, next: boolean) => {
    setStores((all) => all.map((s) => ({ ...s, tests: s.tests.map((t) => (t.id === test.id ? { ...t, answer } : t)) })));
    setKept((k) => new Set(k).add(test.id));
    pokeReviewSteps();
    if (!next) return;
    // The next test still to decide, in the order of the page.
    const at = tests.findIndex((t) => t.id === test.id);
    const after = [...tests.slice(at + 1), ...tests.slice(0, at)].find((t) => statusOf(t) === "open");
    if (after) window.setTimeout(() => document.getElementById(`ab-${after.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Which tests">
          {AB_FILTERS.map((p) => (
            <Button key={p} size="sm" variant="outline" active={pile === p} onClick={() => choose(p)} aria-pressed={pile === p}>
              {AB_FILTER_LABELS[p]} <span className="tabular-nums opacity-70">{counts[p].toLocaleString("en-GB")}</span>
            </Button>
          ))}
        </div>
        {pile === "archive" ? (
          <p className="text-[13px] text-pretty text-muted-foreground">
            Tests that have stopped, kept with their answers and pictures. The testing tool no longer shows their versions, so they have no links.
          </p>
        ) : (
          <p className="text-[13px] text-pretty text-muted-foreground">
            Open each version with its link and look for the change. Then say whether we can picture it and where, or why not. Your answers are kept for the
            crawler and for the learner. The version links open the testing tool’s preview, so your visits stay out of the store’s results.
          </p>
        )}
      </div>
      {shown.length ? (
        shown.map((s) => (
          <section key={s.host} className="flex flex-col gap-2" aria-label={s.host}>
            <h2 className="flex flex-wrap items-baseline gap-x-2 text-[15px] font-bold tracking-[-0.01em]">
              <a href={s.home} target="_blank" rel="noreferrer noopener" className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                {s.host}
              </a>
              <span className="text-[12px] font-normal text-muted-foreground">{pile === "archive"
                  ? plural(s.tests.length, "finished test", "finished tests")
                  : plural(stores.find((x) => x.host === s.host)?.tests.filter((t) => t.live).length ?? s.tests.length, "live test", "live tests")}</span>
            </h2>
            <ul className="flex flex-col gap-2">
              {s.tests.map((t) => (
                <TestCard key={t.id} test={t} onAnswered={answered} />
              ))}
            </ul>
          </section>
        ))
      ) : (
        <p className="rounded-xl border bg-card px-4 py-6 text-center text-[14px] text-muted-foreground">
          {counts.all ? "Nothing in this pile." : "No live A/B tests yet."}
        </p>
      )}
    </div>
  );
}

function TestCard({ test, onAnswered }: { test: AbReviewTest; onAnswered: (t: AbReviewTest, a: AbReviewAnswer | null, next: boolean) => void }) {
  return (
    <li id={`ab-${test.id}`} className={cn("flex scroll-mt-4 flex-col gap-3 rounded-xl border bg-card px-4 py-3.5", test.never && "opacity-70")}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{test.kind}</span>
        {test.name && <span className="text-[14px] font-semibold text-pretty">{test.name}</span>}
        {test.live
          ? test.firstLiveAt && <span className="text-[12px] text-muted-foreground">live since {day(test.firstLiveAt)}{test.lastSeenAt && <>, still live on {day(test.lastSeenAt)}</>}</span>
          : <span className="text-[12px] text-muted-foreground">finished{test.firstLiveAt && <>, live from {day(test.firstLiveAt)}</>}{test.lastSeenAt && <> to {day(test.lastSeenAt)}</>}</span>}
      </div>
      <p className="text-[14px] leading-relaxed text-pretty">{test.idea}</p>
      <p className="text-[12px] text-pretty text-muted-foreground">
        Where: {test.where}
        {test.audience ? ` · Who: ${test.audience}` : ""}
      </p>
      {!test.live ? (
        <>
          <Versions test={test} />
          <Said test={test} />
        </>
      ) : test.never ? (
        <p className="text-[13px] text-muted-foreground">{test.never}</p>
      ) : (
        <>
          <Versions test={test} />
          <Answer test={test} onAnswered={onAnswered} />
        </>
      )}
    </li>
  );
}

function Versions({ test }: { test: AbReviewTest }) {
  return (
    <div className="flex flex-col gap-1.5">
      {test.page && (
        <p className="text-[13px]">
          <span className="text-muted-foreground">The page: </span>
          <OutLink href={test.page}>{pathOf(test.page)}</OutLink>
        </p>
      )}
      <ul className="flex flex-col gap-1">
        {test.versions.map((v) => (
          <li key={v.id} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
            {v.link ? <OutLink href={v.link}>{v.name}</OutLink> : <span className="font-medium">{v.name}</span>}
            <span className="text-muted-foreground">
              {v.control ? "original" : "version"}
              {v.share !== null ? ` · ${v.share}%` : ""}
            </span>
            {v.pictured && (
              <span className="inline-flex items-center gap-0.5 text-[12px] text-emerald-700 dark:text-emerald-400">
                <Check className="size-3" aria-hidden /> pictured
              </span>
            )}
            {v.idea && !v.control && v.idea !== test.idea && <span className="basis-full text-[12px] text-pretty text-muted-foreground">{v.idea}</span>}
          </li>
        ))}
      </ul>
      {test.linkNote && <p className="text-[12px] text-pretty text-muted-foreground">{test.linkNote}</p>}
    </div>
  );
}

/** A finished test's answer, kept as it was: it can no longer be changed. */
function Said({ test }: { test: AbReviewTest }) {
  const a = test.answer;
  return (
    <p className="border-t pt-3 text-[13px] text-pretty">
      {a ? (
        <>
          <span className="font-semibold">{a.verdict === "can" ? "Can picture" : a.verdict === "cannot" ? "Can’t picture" : "Skipped"}</span>
          {a.verdict === "cannot" && a.reason ? `: ${AB_REASONS[a.reason]}` : null}
          {a.note ? <span className="text-muted-foreground"> · “{a.note}”</span> : null}
          <span className="text-muted-foreground"> · {a.by}</span>
        </>
      ) : (
        <span className="text-muted-foreground">Not answered before it finished.</span>
      )}
    </p>
  );
}

function OutLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1 rounded-sm font-medium break-all text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
      <ExternalLink className="size-3 shrink-0" aria-hidden />
    </a>
  );
}

function Answer({ test, onAnswered }: { test: AbReviewTest; onAnswered: (t: AbReviewTest, a: AbReviewAnswer | null, next: boolean) => void }) {
  const [mode, setMode] = useState<"pick" | "can" | "cannot">("pick");
  const [changing, setChanging] = useState(false);
  const [page, setPage] = useState(test.answer?.pageUrl ?? test.page ?? "");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState<AbReason | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<{ answer: AbReviewAnswer | null }>, next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const { answer } = await work();
      onAnswered(test, answer, next);
      setMode("pick");
      setChanging(false);
      setNote("");
      setReason(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const a = test.answer;
  if (a && !changing) {
    return (
      <div className="flex flex-col gap-1.5 border-t pt-3">
        <p className="text-[13px] text-pretty">
          <span className="font-semibold">{a.verdict === "can" ? "Can picture" : a.verdict === "cannot" ? "Can’t picture" : "Skipped for now"}</span>
          {a.verdict === "can" && a.pageUrl ? <> on <OutLink href={a.pageUrl}>{pathOf(a.pageUrl)}</OutLink></> : null}
          {a.verdict === "cannot" && a.reason ? `: ${AB_REASONS[a.reason]}` : null}
          {a.note ? <span className="text-muted-foreground"> · “{a.note}”</span> : null}
        </p>
        <p className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
          <span>
            {a.by}
            {a.at ? `, ${day(a.at)}` : ""}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setChanging(true)} disabled={busy}>
            Change
          </Button>
          <Button size="sm" variant="ghost" onClick={() => run(() => abReviewApi.undo(a.id), false)} disabled={busy}>
            {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null} Take back
          </Button>
        </p>
        {error && <p className="text-[12px] text-destructive" role="alert">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      {mode === "pick" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" onClick={() => setMode("can")} disabled={busy}>
            Can picture
          </Button>
          <Button size="sm" variant="outline" onClick={() => setMode("cannot")} disabled={busy}>
            Can’t picture
          </Button>
          <Button size="sm" variant="ghost" onClick={() => run(() => abReviewApi.answer({ testId: test.id, verdict: "later" }), true)} disabled={busy}>
            {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null} Skip
          </Button>
          {changing && (
            <Button size="sm" variant="ghost" onClick={() => setChanging(false)} disabled={busy}>
              Cancel
            </Button>
          )}
        </div>
      )}
      {mode === "can" && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => abReviewApi.answer({ testId: test.id, verdict: "can", pageUrl: page.trim(), note: note.trim() || undefined }), true);
          }}
        >
          <label className="flex flex-col gap-1 text-[12px] font-medium">
            The page to picture
            <input className={cn(FIELD, "h-8")} type="url" required value={page} onChange={(e) => setPage(e.target.value)} maxLength={AB_REVIEW_LIMITS.url} placeholder="https://" />
          </label>
          <label className="flex flex-col gap-1 text-[12px] font-medium">
            Where on the page is the change?
            <textarea
              className={cn(FIELD, "min-h-16 py-1.5")}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={AB_REVIEW_LIMITS.note}
              placeholder="For example: the cart drawer, after adding a product. Or: the third section, under the hero."
            />
          </label>
          <FormButtons busy={busy} onCancel={() => setMode("pick")} />
        </form>
      )}
      {mode === "cannot" && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!reason) return setError("Pick why it can’t be pictured.");
            run(() => abReviewApi.answer({ testId: test.id, verdict: "cannot", reason, note: note.trim() || undefined }), true);
          }}
        >
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Why not">
            {(Object.keys(AB_REASONS) as AbReason[]).map((r) => (
              <Button key={r} size="sm" variant="outline" active={reason === r} aria-pressed={reason === r} onClick={() => setReason(r)}>
                {AB_REASONS[r]}
              </Button>
            ))}
          </div>
          <label className="flex flex-col gap-1 text-[12px] font-medium">
            Anything to add? (optional)
            <textarea className={cn(FIELD, "min-h-14 py-1.5")} value={note} onChange={(e) => setNote(e.target.value)} maxLength={AB_REVIEW_LIMITS.note} />
          </label>
          <FormButtons busy={busy} onCancel={() => setMode("pick")} />
        </form>
      )}
      {error && <p className="text-[12px] text-destructive" role="alert">{error}</p>}
    </div>
  );
}

function FormButtons({ busy, onCancel }: { busy: boolean; onCancel: () => void }) {
  return (
    <div className="flex items-center gap-1.5">
      <Button size="sm" type="submit" disabled={busy}>
        {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null} Save
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
    </div>
  );
}
