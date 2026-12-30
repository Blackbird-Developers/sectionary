"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Clock, ExternalLink, ImagePlus, LoaderCircle, Play, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { pokeReviewSteps } from "@/components/review-frame";
import { ChoiceCard } from "@/components/review-step-guide";
import { BlockImage } from "@/components/sharp-image";
import { labelFor, PAGE_TYPE_LABEL } from "@/lib/blocks";
import { nightlyLocal } from "@/lib/retake-progress";
import { siteReviewApi, type SiteBlock } from "@/lib/reviews";
import { cn } from "@/lib/utils";
import {
  AB_FILTER_LABELS, AB_FILTERS, AB_LOOK_LABELS, AB_PICTURE_LIMITS, AB_REASONS, AB_REVIEW_LIMITS, abReviewApi, countsOf, inPile, isLater, isOnItsWay,
  fitsTemplate, linksOn, missedWords, pageChoices, samePlace, statusOf, templatePages, waitWords,
  type AbFilter, type AbPageChoice, type AbPicture, type AbReason, type AbReviewAnswer, type AbReviewList, type AbReviewTest, type AbWhen,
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

/** A version's page in words: its path, and which theme or template it previews. */
const pageWords = (url: string) => {
  try {
    const u = new URL(url);
    const view = u.searchParams.get("view");
    const mark = u.searchParams.has("preview_theme_id") ? " (other theme)" : view ? ` (template ${view})` : u.searchParams.has("igTg") ? " (the tool’s preview)" : "";
    return `${pathOf(url)}${mark}`;
  } catch {
    return url;
  }
};

/** What each pile holds, under the piles. */
const PILE_HELP: Record<AbFilter, string> = {
  open: "Open each version with its link and look for the change. Then say whether we can picture it and where, or why not. The version links open the testing tool’s preview, so your visits stay out of the store’s results.",
  waiting: "Answered Can picture: on their way, or left for later. Each says which.",
  missed: "The crawler could not picture these. Each says why, and what would help. Then try again, now or later.",
  pictured: "Every version has its picture.",
  cannot: "Answered Can’t picture.",
  all: "Every live test, whatever its answer.",
  archive: "Tests that have stopped, kept with their answers and pictures. The testing tool no longer shows their versions, so they have no links.",
};

/** Shown when the test is a redirect or whole pages: the reviewer only says the pages open. */
const isWhole = (t: Pick<AbReviewTest, "look">) => t.look === "redirect" || t.look === "pages";

/** How often the page looks again: while a test is on its way, and while one only waits (the night may start it). */
const LOOK_MS = { going: 5_000, waiting: 60_000 } as const;

/**
 * /review/ab (lib/ab-review.ts): every live A/B test of our stores, store by store. Each test says in short what it
 * changes and links to each version; the reviewer answers Can picture (which page, and where on it), Can't picture
 * (why) or Skip, and the next test to decide comes up. Each test has a plain label (lib/ab-review.ts, lookOf): a redirect
 * or whole pages only asks whether the pages open; a test Blimp reads as changing nothing visible suggests Can't
 * picture; a page change asks for the page from Blimp's own pages, never the home page standing in for every page,
 * then the part that changes, clicked on Blimp's picture of that page, and the reviewer's own pictures of each version
 * (pasted, dropped or picked). Can picture also asks when (migration 0051), as a page retake does: now starts the
 * crawler in AWS, later waits for Start all or 02:00 UTC. Each answer then shows where it is: later, on its way and how
 * long it has left, pictured, or missed, what to fix, and Try again. A test answered, or ended, while a pile is open
 * stays where it is until another pile is picked, so the list never jumps under the reader.
 */
export function AbReviewBoard({ initial }: { initial: AbReviewList }) {
  const [stores, setStores] = useState(initial.stores);
  const [pile, setPile] = useState<AbFilter>("open");
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const tests = useMemo(() => stores.flatMap((s) => s.tests), [stores]);
  const counts = useMemo(() => countsOf(tests), [tests]);
  const shown = stores.map((s) => ({ ...s, tests: s.tests.filter((t) => kept.has(t.id) || inPile(t, pile)) })).filter((s) => s.tests.length);
  // The clock the time left is told by: it moves on with each look.
  const [now, setNow] = useState(() => Date.now());
  // An answer given while a look is on its way is newer than what the look brings back: that look is dropped.
  const version = useRef(0);

  const look = useCallback(async () => {
    const at = version.current;
    const list = await abReviewApi.list().catch(() => null); // The next look tries again.
    if (!list || at !== version.current) return;
    setKept((k) => {
      const all = new Set(k);
      for (const t of tests) if (inPile(t, pile)) all.add(t.id);
      return all;
    });
    setStores(list.stores);
    setNow(Date.now());
  }, [tests, pile]);

  const every = tests.some(isOnItsWay) ? LOOK_MS.going : counts.waiting ? LOOK_MS.waiting : null;
  useEffect(() => {
    if (!every) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void look();
    }, every);
    return () => window.clearInterval(timer);
  }, [every, look]);

  const choose = (p: AbFilter) => {
    setPile(p);
    setKept(new Set());
  };

  const answered = (test: AbReviewTest, answer: AbReviewAnswer | null, next: boolean) => {
    version.current += 1;
    setNow(Date.now());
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
        <p className="text-[13px] text-pretty text-muted-foreground">{PILE_HELP[pile]}</p>
      </div>
      {pile === "waiting" && <StartAll waiting={tests.filter(isLater).length} onStarted={look} />}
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
                <TestCard key={t.id} test={t} now={now} onAnswered={answered} />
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

/** The answers left for later, to start at once in one run: as Retakes on Review does for pages (components/later-retakes.tsx). */
function StartAll({ waiting, onStarted }: { waiting: number; onStarted: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setNote(null);
    try {
      const started = await abReviewApi.startLater();
      setNote(started ? `Started: ${plural(started, "test is", "tests are")} pictured in one run. Each card shows how far it is.` : "Nothing was waiting any more.");
      await onStarted();
    } catch (e) {
      setNote(e instanceof Error ? e.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  if (!waiting && !note) return null;
  return (
    <section aria-label="Left for later" className="flex flex-col gap-2 rounded-xl border bg-card p-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex min-w-60 flex-1 flex-col">
          <span className="font-medium">{waiting ? `Left for later: ${plural(waiting, "test", "tests")}` : "Left for later"}</span>
          {waiting > 0 && (
            <span className="text-[12px] text-pretty text-muted-foreground">
              Start all pictures them now, in one run. Otherwise they start by themselves at 02:00 UTC ({nightlyLocal()} your time).
            </span>
          )}
        </div>
        {waiting > 0 && (
          <Button size="sm" onClick={start} disabled={busy}>
            <Play /> {busy ? "Starting…" : `Start all ${waiting}`}
          </Button>
        )}
      </div>
      {note && <p role="status" className="text-[12px] text-pretty text-muted-foreground">{note}</p>}
    </section>
  );
}

function TestCard({ test, now, onAnswered }: { test: AbReviewTest; now: number; onAnswered: (t: AbReviewTest, a: AbReviewAnswer | null, next: boolean) => void }) {
  return (
    <li id={`ab-${test.id}`} className={cn("flex scroll-mt-4 flex-col gap-3 rounded-xl border bg-card px-4 py-3.5", test.never && "opacity-70")}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-semibold tracking-wide uppercase", !test.never && test.look !== "change" ? "bg-primary/15 text-link" : "bg-muted text-muted-foreground")}>
          {test.never ? test.kind : AB_LOOK_LABELS[test.look]}
        </span>
        {test.name && <span className="text-[14px] font-semibold text-pretty">{test.name}</span>}
        {test.live
          ? test.firstLiveAt && <span className="text-[12px] text-muted-foreground">live since {day(test.firstLiveAt)}{test.lastSeenAt && <>, still live on {day(test.lastSeenAt)}</>}</span>
          : <span className="text-[12px] text-muted-foreground">finished{test.firstLiveAt && <>, live from {day(test.firstLiveAt)}</>}{test.lastSeenAt && <> to {day(test.lastSeenAt)}</>}</span>}
      </div>
      <p className="text-[14px] leading-relaxed text-pretty">{test.idea}</p>
      {!test.never && (
        <p className={cn("text-[13px] text-pretty", test.look === "change" ? "text-muted-foreground" : "rounded-lg bg-muted/60 px-3 py-2")}>{test.lookNote}</p>
      )}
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
          <Answer test={test} now={now} onAnswered={onAnswered} />
        </>
      )}
    </li>
  );
}

function Versions({ test }: { test: AbReviewTest }) {
  if (isWhole(test) && !test.never) return <WholePages test={test} />;
  if (test.template && test.live && !test.never) return <TemplateVersions test={test} />;
  return (
    <div className="flex flex-col gap-1.5">
      {test.page && (
        <p className="text-[13px]">
          {test.pageGiven ? (
            <>
              <span className="text-muted-foreground">The page: </span>
              <OutLink href={test.page}>{pathOf(test.page)}</OutLink>
            </>
          ) : (
            <>
              <span className="text-muted-foreground">The links open on </span>
              <OutLink href={test.page}>{pathOf(test.page)}</OutLink>
              <span className="text-muted-foreground">: the change may be on another page.</span>
            </>
          )}
        </p>
      )}
      <VersionList test={test} links={test.versions.map((v) => v.link)} />
      {test.linkNote && <p className="text-[12px] text-pretty text-muted-foreground">{test.linkNote}</p>}
    </div>
  );
}

function VersionList({ test, links }: { test: AbReviewTest; links: (string | null)[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {test.versions.map((v, i) => (
        <li key={v.id} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
          {links[i] ? <OutLink href={links[i]!}>{v.name}</OutLink> : <span className="font-medium">{v.name}</span>}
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
  );
}

/**
 * A template test that names no page (Art, 30 Dec 2026): its links open on the first of Blimp's pages of the store
 * that the template can show on, a product page for a product template. No such page: the reviewer gives one under
 * "Can picture", and the links are made there (PickedLinks).
 */
function TemplateVersions({ test }: { test: AbReviewTest }) {
  const pages = useStorePages(test.host);
  const kind = templatePages(test.template!.type);
  const at = pageChoices(pages ?? [], test, 50).find((c) => fitsTemplate(test.template!.type, c.url))?.url ?? null;
  const links = at ? linksOn(test, at) : null;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[13px] text-pretty">
        {pages === null ? (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> Finding one of the store’s {kind}…
          </span>
        ) : at && links ? (
          <>
            <span className="text-muted-foreground">The test swaps the template of the store’s {kind}. The links open on </span>
            <OutLink href={at}>{pathOf(at)}</OutLink>
            <span className="text-muted-foreground">, one of them.</span>
          </>
        ) : (
          <span className="text-muted-foreground">
            The test swaps the template of the store’s {kind}, and Blimp has none of them. Choose Can picture and give one’s address: the links are made there.
          </span>
        )}
      </p>
      <VersionList test={test} links={links ?? test.versions.map(() => null)} />
      {test.linkNote && <p className="text-[12px] text-pretty text-muted-foreground">{test.linkNote}</p>}
    </div>
  );
}

/**
 * Under the page picked for "Can picture": each version's link on that page, where the card's own links open on
 * another (a template test, or a page change whose links open on the home page). For a template test on a page its
 * template cannot show on, why that page will not do.
 */
function PickedLinks({ test, page }: { test: AbReviewTest; page: string }) {
  const links = linksOn(test, page);
  if (!links) {
    if (!test.template || !/^https?:\/\/[^/]+\//i.test(page)) return null;
    return (
      <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[12px] text-pretty" role="status">
        This test swaps the template of the store’s {templatePages(test.template.type)}, so it can only be pictured on one of them. Pick one.
      </p>
    );
  }
  return (
    <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[12px]">
      <span className="text-muted-foreground">Each version on this page:</span>
      {test.versions.map((v, i) => (
        <OutLink key={v.id} href={links[i]}>{v.name}</OutLink>
      ))}
    </p>
  );
}

/** A redirect's or a theme's versions side by side: each is its own page. */
function WholePages({ test }: { test: AbReviewTest }) {
  return (
    <div className="flex flex-col gap-1.5">
      <ul className="grid gap-2 sm:grid-cols-2">
        {test.versions.map((v) => (
          <li key={v.id} className="flex min-w-0 flex-col gap-1 rounded-lg border px-3 py-2.5">
            <span className="text-[12px] text-muted-foreground">
              {v.control ? "Original" : "Version"}
              {v.share !== null ? ` · ${v.share}% of shoppers` : ""}
            </span>
            <span className="text-[13px] font-semibold text-pretty">{v.name}</span>
            {v.link ? <span className="text-[13px]"><OutLink href={v.link}>{pageWords(v.link)}</OutLink></span> : null}
            {v.pictured && (
              <span className="inline-flex items-center gap-0.5 text-[12px] text-emerald-700 dark:text-emerald-400">
                <Check className="size-3" aria-hidden /> pictured
              </span>
            )}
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

function Answer({ test, now, onAnswered }: { test: AbReviewTest; now: number; onAnswered: (t: AbReviewTest, a: AbReviewAnswer | null, next: boolean) => void }) {
  const [mode, setMode] = useState<"pick" | "can" | "cannot">("pick");
  const [changing, setChanging] = useState(false);
  // "I can see a change", on a test Blimp reads as changing nothing a shopper sees.
  const [seen, setSeen] = useState(false);
  // The test's own page when it names one; else none, so the reviewer picks the page where they saw the change.
  const [page, setPage] = useState(test.answer?.pageUrl ?? (test.pageGiven ? test.page : null) ?? "");
  const [partId, setPartId] = useState<string | null>(test.answer?.part?.blockId ?? null);
  const [pictures, setPictures] = useState<AbPicture[]>(test.answer?.pictures ?? []);
  const [uploading, setUploading] = useState(0);
  const [note, setNote] = useState("");
  const [reason, setReason] = useState<AbReason | null>(null);
  const [when, setWhen] = useState<AbWhen | null>(null);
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
      setWhen(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const skip = () => run(() => abReviewApi.answer({ testId: test.id, verdict: "later" }), true);

  const a = test.answer;
  if (a && !changing) {
    const status = statusOf(test);
    const wait = status === "waiting" ? waitWords(a, now) : null;
    const missed = status === "missed" ? missedWords(a) : null;
    const going = isOnItsWay(test);
    const again = (w: AbWhen) => run(() => abReviewApi.again(a.id, w), false);
    return (
      <div className="flex flex-col gap-1.5 border-t pt-3">
        <p className="text-[13px] text-pretty">
          <span className="font-semibold">{a.verdict === "can" ? "Can picture" : a.verdict === "cannot" ? "Can’t picture" : "Skipped for now"}</span>
          {a.verdict === "can" && a.pageUrl ? <> on <OutLink href={a.pageUrl}>{pathOf(a.pageUrl)}</OutLink></> : null}
          {a.verdict === "cannot" && a.reason ? `: ${AB_REASONS[a.reason]}` : null}
          {a.part ? <span className="text-muted-foreground"> · the part: {labelFor(a.part.type)}, {a.part.index + 1}{ordinal(a.part.index + 1)} on the page ({a.part.viewport === "mobile" ? "mobile" : "web"})</span> : null}
          {a.note ? <span className="text-muted-foreground"> · “{a.note}”</span> : null}
        </p>
        {a.pictures.length > 0 && <PictureRow test={test} pictures={a.pictures} />}
        {a.verdict === "can" && (
          <p className={cn("rounded-lg px-3 py-2 text-[13px] text-pretty", status === "pictured" ? "bg-emerald-500/10" : missed ? "bg-amber-500/10" : "bg-muted/60")} role="status">
            {status === "pictured" ? (
              <span className="font-medium">Pictured.</span>
            ) : missed ? (
              <>
                <span className="font-medium">{day(missed.at)}: </span>
                {missed.line}
                {missed.fix && !isWhole(test) && <span className="text-muted-foreground"> {missed.fix}</span>}
              </>
            ) : (
              <>
                {going && <LoaderCircle className="mr-1.5 inline size-3.5 animate-spin align-[-2px] text-muted-foreground" aria-hidden />}
                <span className="font-medium">{wait?.title ?? "Waiting."}</span>
                {wait?.line && <span className="text-muted-foreground"> {wait.line}</span>}
              </>
            )}
          </p>
        )}
        <p className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
          <span>
            {a.by}
            {a.at ? `, ${day(a.at)}` : ""}
          </span>
          {missed?.fix && !isWhole(test) && (
            <Button size="sm" variant="outline" onClick={() => { setChanging(true); setMode("can"); }} disabled={busy}>
              Fix it
            </Button>
          )}
          {status === "missed" && (
            <>
              <Button size="sm" variant="outline" onClick={() => again("now")} disabled={busy}>
                <RotateCcw /> Try again now
              </Button>
              <Button size="sm" variant="ghost" onClick={() => again("later")} disabled={busy}>
                Try again later
              </Button>
            </>
          )}
          {status === "waiting" && !going && (
            <Button size="sm" variant="outline" onClick={() => again("now")} disabled={busy}>
              <Play /> Picture it now
            </Button>
          )}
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

  // A redirect's or a theme's pages open: nothing more to say but when.
  const yes = (w: AbWhen) => {
    if (test.page) void run(() => abReviewApi.answer({ testId: test.id, verdict: "can", pageUrl: test.page!, when: w }), true);
  };
  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      {mode === "pick" && isWhole(test) && (
        <div className="flex flex-col gap-2">
          <p className="text-[13px] font-medium">Do {test.versions.length === 2 ? "both pages" : "the pages"} open, and look as described?</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" onClick={() => yes("now")} disabled={busy || !test.page}>
              {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null} Yes, picture {test.versions.length === 2 ? "both pages" : "the pages"} now
            </Button>
            <Button size="sm" variant="outline" onClick={() => yes("later")} disabled={busy || !test.page}>
              Yes, later
            </Button>
            <PickRest busy={busy} changing={changing} onCannot={() => setMode("cannot")} onSkip={skip} onCancel={() => setChanging(false)} />
          </div>
        </div>
      )}
      {mode === "pick" && test.look === "hidden" && !seen && (
        <div className="flex flex-col gap-2">
          <p className="text-[13px] text-pretty">
            <span className="font-semibold">Blimp suggests: Can’t picture.</span>{" "}
            <span className="text-muted-foreground">Open the versions to check. If you see a difference, say so.</span>
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" onClick={() => run(() => abReviewApi.answer({ testId: test.id, verdict: "cannot", reason: "no-change" }), true)} disabled={busy}>
              {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null} Agree
            </Button>
            <Button size="sm" variant="outline" onClick={() => setSeen(true)} disabled={busy}>
              I can see a change
            </Button>
            <Button size="sm" variant="ghost" onClick={skip} disabled={busy}>
              Skip
            </Button>
            {changing && (
              <Button size="sm" variant="ghost" onClick={() => setChanging(false)} disabled={busy}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      )}
      {mode === "pick" && !isWhole(test) && (test.look !== "hidden" || seen) && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" onClick={() => setMode("can")} disabled={busy}>
            Can picture
          </Button>
          <PickRest busy={busy} changing={changing} onCannot={() => setMode("cannot")} onSkip={skip} onCancel={() => setChanging(false)} />
        </div>
      )}
      {mode === "can" && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!page.trim()) return setError("Pick the page where you saw the change.");
            if (test.template && !fitsTemplate(test.template.type, page.trim())) return setError(`Pick one of the store’s ${templatePages(test.template.type)}: the template shows only there.`);
            if (uploading) return setError("Wait for your pictures to finish.");
            if (!when) return setError("Pick when to picture it: now or later.");
            run(() => abReviewApi.answer({
              testId: test.id, verdict: "can", pageUrl: page.trim(), note: note.trim() || undefined, partId: partId ?? undefined, pictures: pictures.map((p) => p.id), when,
            }), true);
          }}
        >
          <PagePicker test={test} value={page} onChange={(url) => { setPage(url); setPartId(null); }} />
          {page.trim() && <PickedLinks test={test} page={page.trim()} />}
          {page.trim() && <PartPicker host={test.host} page={page.trim()} value={partId} onChange={setPartId} />}
          <PicturesField test={test} pictures={pictures} onChange={setPictures} onUploading={(n) => setUploading((u) => u + n)} />
          <label className="flex flex-col gap-1 text-[12px] font-medium">
            Anything else that would help? (optional)
            <textarea
              className={cn(FIELD, "min-h-14 py-1.5")}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={AB_REVIEW_LIMITS.note}
              placeholder="For example: only in the cart drawer, after adding a product."
            />
          </label>
          <WhenChoices value={when} onChange={(w) => { setWhen(w); setError(null); }} />
          <FormButtons busy={busy || uploading > 0} onCancel={() => setMode("pick")} />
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

/** When to picture it: the two choices a page retake has (components/retake-when.tsx), in this review's words. */
function WhenChoices({ value, onChange }: { value: AbWhen | null; onChange: (when: AbWhen) => void }) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-[12px] font-medium">When to picture it</legend>
      <div role="radiogroup" aria-label="When to picture it" className="grid gap-2 sm:grid-cols-2">
        <ChoiceCard on={value === "now"} onClick={() => onChange("now")} icon={<RotateCcw />} title="Now" about="Starts within seconds, in AWS. Takes about 8 minutes." />
        <ChoiceCard on={value === "later"} onClick={() => onChange("later")} icon={<Clock />} title="Later, with others" about="Waits under Waiting. Someone presses Start all, or it starts by itself at 02:00 UTC." />
      </div>
    </fieldset>
  );
}

/** Can't picture, Skip, and Cancel while an answer is being changed: the buttons every first question ends with. */
function PickRest({ busy, changing, onCannot, onSkip, onCancel }: { busy: boolean; changing: boolean; onCannot: () => void; onSkip: () => void; onCancel: () => void }) {
  return (
    <>
      <Button size="sm" variant="outline" onClick={onCannot} disabled={busy}>
        Can’t picture
      </Button>
      <Button size="sm" variant="ghost" onClick={onSkip} disabled={busy}>
        {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null} Skip
      </Button>
      {changing && (
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      )}
    </>
  );
}

const ordinal = (n: number) => (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th");

/** The parts Blimp captured of each store, page by page in page order, asked for once a store (the site reviews' list). */
const storeBlocksBy = new Map<string, Promise<SiteBlock[]>>();
function storeBlocks(host: string) {
  let blocks = storeBlocksBy.get(host);
  if (!blocks) {
    blocks = siteReviewApi.blocksOf(host);
    blocks.catch(() => storeBlocksBy.delete(host));
    storeBlocksBy.set(host, blocks);
  }
  return blocks;
}
const storePages = (host: string) =>
  storeBlocks(host).then((blocks) => {
    const by = new Map<string, { url: string; type: string }>();
    for (const b of blocks) if (!by.has(b.pageUrl)) by.set(b.pageUrl, { url: b.pageUrl, type: b.pageType });
    return [...by.values()];
  });

/** Blimp's pages of a store, or null while they load. */
function useStorePages(host: string): { url: string; type: string }[] | null {
  const [pages, setPages] = useState<{ host: string; pages: { url: string; type: string }[] } | null>(null);
  useEffect(() => {
    let live = true;
    storePages(host).then((p) => live && setPages({ host, pages: p }), () => live && setPages({ host, pages: [] }));
    return () => {
      live = false;
    };
  }, [host]);
  return pages?.host === host ? pages.pages : null;
}

function useStoreBlocks(host: string): SiteBlock[] | null {
  const [blocks, setBlocks] = useState<{ host: string; blocks: SiteBlock[] } | null>(null);
  useEffect(() => {
    let live = true;
    storeBlocks(host).then((b) => live && setBlocks({ host, blocks: b }), () => live && setBlocks({ host, blocks: [] }));
    return () => {
      live = false;
    };
  }, [host]);
  return blocks?.host === host ? blocks.blocks : null;
}

/**
 * The part of the page that changes, clicked on Blimp's own picture of the page, web or mobile: the crawler then
 * pictures that part, found again by its place (lib/ab-review.ts AbPart). Optional: with none, the crawler looks for
 * the part that differs between the versions, or the one that looks like the reviewer's pictures.
 */
function PartPicker({ host, page, value, onChange }: { host: string; page: string; value: string | null; onChange: (id: string | null) => void }) {
  const all = useStoreBlocks(host);
  const blocks = useMemo(() => (all ?? []).filter((b) => samePlace(b.pageUrl, page)), [all, page]);
  const viewports = [...new Set(blocks.map((b) => b.viewport))].sort();
  const [viewport, setViewport] = useState<string | null>(null);
  const shownViewport = viewport && viewports.includes(viewport) ? viewport : (blocks.find((b) => b.id === value)?.viewport ?? viewports[0]);
  const shown = blocks.filter((b) => b.viewport === shownViewport);
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-[12px] font-medium">The part that changes (optional)</legend>
      {all === null ? (
        <p className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> Blimp’s picture of the page…
        </p>
      ) : !blocks.length ? (
        <p className="text-[12px] text-pretty text-muted-foreground">Blimp has no picture of this page yet. Add your pictures below, so it can find the part.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="text-[12px] text-pretty text-muted-foreground">Click it on Blimp’s picture of the page.</p>
            {viewports.length > 1 &&
              viewports.map((v) => (
                <Button key={v} size="sm" variant="outline" active={shownViewport === v} aria-pressed={shownViewport === v} onClick={() => setViewport(v)}>
                  {v === "mobile" ? "Mobile" : "Web"}
                </Button>
              ))}
            {value && (
              <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
                Clear
              </Button>
            )}
          </div>
          <ol className="grid max-h-[420px] grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2 overflow-y-auto rounded-lg border bg-muted/30 p-2" aria-label="The page’s parts, top to bottom">
            {shown.map((b, i) => {
              const on = value === b.id;
              return (
                <li key={b.id}>
                  <button
                    type="button"
                    onClick={() => onChange(on ? null : b.id)}
                    aria-pressed={on}
                    aria-label={`${labelFor(b.type)}, ${i + 1}${ordinal(i + 1)} on the page`}
                    className={cn(
                      "group relative block w-full overflow-hidden rounded-md border bg-background text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                      on ? "border-primary ring-2 ring-primary" : "hover:border-foreground/30",
                    )}
                    style={{ backgroundColor: b.bg }}
                  >
                    <span className="block h-[110px] overflow-hidden">
                      <BlockImage thumb={b.thumb} src={b.src} w={b.w} h={b.h} fromTop className={cn("block h-full w-full", b.w / b.h > 1.5 ? "object-contain" : "object-cover object-top")} />
                    </span>
                    <span className="flex items-center justify-between gap-1 border-t bg-card px-1.5 py-1 text-[11px]">
                      <span className="truncate">{i + 1}. {labelFor(b.type)}</span>
                      {on && <Check className="size-3.5 shrink-0 text-link" aria-hidden />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </fieldset>
  );
}

/**
 * The reviewer's own pictures of each version: pasted (click a version's box, then Ctrl+V), dropped, or picked. Each is
 * kept as soon as it is given (POST /api/reviews/ab/pictures), at most two a version. Optional; with them, Blimp checks
 * its own pictures look like these before it keeps them.
 */
function PicturesField({ test, pictures, onChange, onUploading }: {
  test: AbReviewTest;
  pictures: AbPicture[];
  onChange: React.Dispatch<React.SetStateAction<AbPicture[]>>;
  onUploading: (n: number) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busyOn, setBusyOn] = useState<ReadonlySet<string>>(new Set());
  const add = async (versionId: string, files: File[]) => {
    setError(null);
    if (busyOn.has(versionId)) return;
    const room = AB_PICTURE_LIMITS.perVersion - pictures.filter((p) => p.versionId === versionId).length;
    const take = files.filter((f) => (AB_PICTURE_LIMITS.types as readonly string[]).includes(f.type)).slice(0, Math.max(0, room));
    if (!take.length) return setError(room <= 0 ? `At most ${AB_PICTURE_LIMITS.perVersion} pictures of each version.` : "Pictures must be PNG, JPEG or WebP.");
    if (take.some((f) => f.size > AB_PICTURE_LIMITS.bytes)) return setError("A picture may be at most 5 MB.");
    setBusyOn((s) => new Set(s).add(versionId));
    onUploading(take.length);
    try {
      for (const f of take) {
        const { picture } = await abReviewApi.picture(test.id, versionId, f);
        onChange((all) => [...all, picture]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "The picture could not be kept. Try again.");
    } finally {
      onUploading(-take.length);
      setBusyOn((s) => {
        const n = new Set(s);
        n.delete(versionId);
        return n;
      });
    }
  };
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-[12px] font-medium">Your pictures of each version (optional)</legend>
      <p className="text-[12px] text-pretty text-muted-foreground">Take a screenshot of the change in each version. Click a box and paste it, drop it there, or pick a file.</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {test.versions.map((v) => {
          const mine = pictures.filter((p) => p.versionId === v.id);
          const busy = busyOn.has(v.id);
          return (
            <li key={v.id}>
              <div
                tabIndex={0}
                role="group"
                aria-label={`Pictures of ${v.name}`}
                onPaste={(e) => {
                  const files = [...e.clipboardData.files];
                  if (files.length) {
                    e.preventDefault();
                    add(v.id, files);
                  }
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  add(v.id, [...e.dataTransfer.files]);
                }}
                className="flex min-h-[92px] flex-col gap-1.5 rounded-lg border border-dashed px-2.5 py-2 outline-none focus-visible:border-solid focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <span className="text-[12px]">
                  <span className="font-medium">{v.name}</span> <span className="text-muted-foreground">{v.control ? "original" : "version"}</span>
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {mine.map((p) => (
                    <span key={p.id} className="relative">
                      {/* eslint-disable-next-line @next/next/no-img-element -- staff-only pictures from our own route */}
                      <img src={p.url} alt="" className="h-14 w-20 rounded border object-cover object-top" />
                      <button
                        type="button"
                        onClick={() => onChange((all) => all.filter((x) => x.id !== p.id))}
                        className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border bg-card outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label="Leave this picture out"
                      >
                        <X className="size-3" aria-hidden />
                      </button>
                    </span>
                  ))}
                  {busy && <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-label="Keeping the picture" />}
                  {mine.length < AB_PICTURE_LIMITS.perVersion && (
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[12px] text-link hover:bg-muted focus-within:ring-2 focus-within:ring-ring">
                      <ImagePlus className="size-3.5" aria-hidden /> Pick a file
                      <input
                        type="file"
                        accept={AB_PICTURE_LIMITS.types.join(",")}
                        multiple
                        className="sr-only"
                        onChange={(e) => {
                          add(v.id, [...(e.target.files ?? [])]);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {error && <p className="text-[12px] text-destructive" role="alert">{error}</p>}
    </fieldset>
  );
}

/** An answer's pictures, small, each opening full size. */
function PictureRow({ test, pictures }: { test: AbReviewTest; pictures: AbPicture[] }) {
  const name = (id: string) => test.versions.find((v) => v.id === id)?.name ?? "a version";
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Your pictures">
      {pictures.map((p) => (
        <li key={p.id} className="flex flex-col gap-0.5">
          <a href={p.url} target="_blank" rel="noreferrer noopener" className="rounded outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {/* eslint-disable-next-line @next/next/no-img-element -- staff-only pictures from our own route */}
            <img src={p.url} alt={`Your picture of ${name(p.versionId)}`} className="h-14 w-20 rounded border object-cover object-top" />
          </a>
          <span className="max-w-20 truncate text-[11px] text-muted-foreground">{name(p.versionId)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The page to picture: the test's own page when it names one, then the store's pages Blimp has (lib/ab-review.ts,
 * pageChoices), product pages first when the test points there, or another page by its address. Never the home page
 * filled in for a test that runs everywhere: the change is seldom there (alyahealth and baserange, 13 Dec 2026).
 */
function PagePicker({ test, value, onChange }: { test: AbReviewTest; value: string; onChange: (url: string) => void }) {
  const [pages, setPages] = useState<{ url: string; type: string }[] | null>(null);
  const [other, setOther] = useState(false);
  useEffect(() => {
    let live = true;
    storePages(test.host).then((p) => live && setPages(p), () => live && setPages([]));
    return () => {
      live = false;
    };
  }, [test.host]);
  const choices: AbPageChoice[] = pageChoices(pages ?? [], test);
  const picked = !other && choices.some((c) => c.url === value);
  const typing = other || (!!value && !picked) || (pages !== null && !choices.length);
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-[12px] font-medium">The page where you saw the change</legend>
      {!test.pageGiven && (
        <p className="text-[12px] text-pretty text-muted-foreground">
          {test.template
            ? `Its template shows on the store’s ${templatePages(test.template.type)}: pick the one where you saw it.`
            : test.productFirst ? "Its description points at product pages: pick one where you saw it." : "The test does not name a page: pick the one where you saw it."}
        </p>
      )}
      {pages === null && !test.pageGiven ? (
        <p className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> Blimp’s pages of {test.host}…
        </p>
      ) : null}
      {choices.map((c) => (
        <label key={c.url} className="flex min-w-0 items-baseline gap-2 text-[13px]">
          <input
            type="radio"
            name={`ab-page-${test.id}`}
            className="translate-y-0.5 accent-[var(--primary)]"
            checked={!typing && value === c.url}
            onChange={() => {
              setOther(false);
              onChange(c.url);
            }}
          />
          <span className="min-w-0 break-all">{pathOf(c.url)}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{c.given ? "the test’s page" : (PAGE_TYPE_LABEL[c.type] ?? c.type)}</span>
        </label>
      ))}
      {(choices.length > 0 || pages !== null) && (
        <label className="flex items-baseline gap-2 text-[13px]">
          <input
            type="radio"
            name={`ab-page-${test.id}`}
            className="translate-y-0.5 accent-[var(--primary)]"
            checked={typing}
            onChange={() => {
              setOther(true);
              onChange("");
            }}
          />
          Another page
        </label>
      )}
      {typing && (
        <input
          className={cn(FIELD, "h-8")}
          type="url"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={AB_REVIEW_LIMITS.url}
          placeholder={`https://${test.host}/products/…`}
          aria-label="The page’s address"
          autoFocus={other}
        />
      )}
    </fieldset>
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
