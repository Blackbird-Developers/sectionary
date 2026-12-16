"use client";

// The block viewer's A/B tests (A/B test tracking brief, "Show it"): the badge at the top right of the
// block, and the "A/B test" panel it opens in the info column. What they say comes from
// GET /api/blocks/[id]/tests, where the display rules are applied. Each version is shown by the text it
// shows, in our own type, and, where the page holds every version, by a picture Blimp made of it in its
// own browser from the page it captured (src/ab-versions.ts), never one taken from the store. The
// version our capture of the block shows is marked, and, once a test has ended, the version the store kept, as
// our first capture after the end shows it. The store page's "A/B tests" tab (components/store-tests.tsx) and the
// library's page draw their tests with the same pieces, versions side by side.

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight, Camera, FlaskConical, PackageCheck } from "lucide-react";
import type { AbDescribedShown, AbOutcome, AbTestBlock, AbTestShown, AbVariationShown, AbWhere, BlockTests } from "@/contracts/api";
import { ProOnly } from "@/components/view-limit";
import { useAccess } from "@/lib/account";
import { API_MODE, assetUrl } from "@/lib/data-source";
import { hexColor } from "@/lib/ab-described";
import { wordDiff } from "@/lib/ab-tests";
import { cn } from "@/lib/utils";

/** Answers already had, so stepping back to a block shows its badge at once. A locked answer is not kept: a plan can change. */
const known = new Map<string, BlockTests>();

/** The block's tests; null until they answer, on a shared board, in sample mode, or when the request fails (no badge then). */
export function useBlockTests(blockId: string, enabled: boolean): BlockTests | null {
  const [tests, setTests] = useState<BlockTests | null>(null);
  useEffect(() => {
    if (!API_MODE || !enabled) return;
    let alive = true;
    const had = known.get(blockId);
    (had
      ? Promise.resolve(had)
      : fetch(`/api/blocks/${encodeURIComponent(blockId)}/tests`).then((r) => (r.ok ? (r.json() as Promise<BlockTests>) : Promise.reject(new Error(`HTTP ${r.status}`))))
    )
      .then((t) => {
        if (t.tests) known.set(blockId, t);
        if (alive) setTests(t);
      })
      .catch(() => {}); // no badge: the block reads as it always did
    return () => {
      alive = false;
    };
  }, [blockId, enabled]);
  return enabled && tests?.blockId === blockId ? tests : null;
}

/** The panel's tab label. */
export const testsTabLabel = (tests: BlockTests) => (tests.count > 1 ? "A/B tests" : "A/B test");

const SHIPPED_SAID = "This block shows the version the store shipped after an A/B test";
const SAID: Record<NonNullable<BlockTests["badge"]>["state"], Record<AbWhere, string>> = {
  live: {
    block: "This block is in a live A/B test",
    page: "This page is in a live A/B test",
    store: "This store is running an A/B test on other pages",
  },
  ended: {
    block: "This block was in an A/B test",
    page: "This page was in an A/B test",
    store: "This store ran an A/B test",
  },
  shipped: { block: SHIPPED_SAID, page: SHIPPED_SAID, store: SHIPPED_SAID },
};

/** A test as both views draw it: the block panel's, and the store page's tab's (which has no `where`). */
export type TestLike = Omit<AbTestShown, "where">;

export function LiveDot() {
  return (
    <span aria-hidden className="relative inline-flex size-2 shrink-0">
      <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500/60 motion-reduce:hidden" />
      <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
    </span>
  );
}

/**
 * The badge over the block's top right corner: "A/B testing" while the store runs a test, "A/B tested"
 * for an ended one on this block or its page, "Shipped from A/B test" for a block that shows the version
 * the store kept once a test ended. Quieter when the test is on other pages of the store.
 */
export function AbTestBadge({ tests, open, onClick, className }: { tests: BlockTests; open: boolean; onClick: () => void; className?: string }) {
  const { badge } = tests;
  if (!badge) return null;
  const live = badge.state === "live", shipped = badge.state === "shipped";
  const label = live ? "A/B testing" : shipped ? "Shipped from A/B test" : "A/B tested";
  const said = SAID[badge.state][badge.where];
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-controls="block-info"
      aria-label={`${label}. ${said}.`}
      title={`${said}. ${shipped ? "See the test." : "See what it changes."}`}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full bg-white px-3 text-[12px] font-semibold text-neutral-900 shadow-[0_1px_2px_rgb(0_0_0/0.12),0_4px_12px_rgb(0_0_0/0.12)] outline-none transition-transform duration-150 hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring active:scale-95 motion-reduce:transition-none touch:h-11",
        badge.where === "store" && "bg-white/90 font-medium text-neutral-600",
        open && "ring-2 ring-primary",
        className,
      )}
    >
      {live ? <LiveDot /> : shipped ? <PackageCheck aria-hidden className="size-3.5 text-blue-600" /> : <FlaskConical aria-hidden className="size-3.5 text-neutral-500" />}
      {label}
    </button>
  );
}

const GROUP: Record<AbWhere, string> = { block: "On this block", page: "On this page", store: "Elsewhere on this store" };

/**
 * The "A/B test" tab: the tests on this block first, each with its versions, who sees them and for how long.
 * `host`, the block's store, links to every test it has run, on its store page.
 */
export function BlockTestsPanel({ tests, host }: { tests: BlockTests; host?: string }) {
  const access = useAccess();
  const storePage = host ? `/sites/${encodeURIComponent(host)}` : null;
  // Already on that store page (a block opened from its tab): no link back to where the reader is.
  const onStorePage = usePathname() === storePage;
  // The server leaves the tests out for a plan without them; the plan as this browser has it agrees (and the dev plan switch shows it).
  if (!tests.tests || !access.can("ab-tests")) {
    return (
      <ProOnly title="A/B tests come with Pro" signedIn={access.signedIn}>
        {tests.badge?.state === "live" ? "This store is running an A/B test right now. "
          : tests.badge?.state === "shipped" ? "This block shows a version the store shipped after an A/B test. " : "This store ran an A/B test here. "}
        See what it changes, every version side by side, who sees each and for how long. Included in Pro and in the 7-day trial.
      </ProOnly>
    );
  }
  const listed = tests.tests;
  const groups = (["block", "page", "store"] as const).map((where) => [where, listed.filter((t) => t.where === where)] as const).filter(([, ts]) => ts.length > 0);
  return (
    <div className="flex flex-col gap-5 px-4 py-4">
      {groups.map(([where, list]) => (
        <section key={where} aria-label={GROUP[where]} className="flex flex-col gap-2.5">
          <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{GROUP[where]}</h4>
          {list.map((t) => (where === "store" ? <TestSummary key={t.id} test={t} /> : <TestCard key={t.id} test={t} />))}
        </section>
      ))}
      {storePage && !onStorePage && (
        <Link
          href={`${storePage}?tab=tests`}
          className="inline-flex items-center gap-1.5 self-start rounded-sm text-[12px] font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11"
        >
          Every test {host} has run <ArrowRight aria-hidden className="size-3.5" />
        </Link>
      )}
      <TestsNote />
    </div>
  );
}

/** What the tests are read from, and what that cannot tell. */
export function TestsNote() {
  return (
    <p className="text-[12px] text-muted-foreground text-pretty">
      Read from the store&apos;s testing tool once a day. We can&apos;t see results, so we never say which version won, and tests a store runs on its own server don&apos;t show up here.
    </p>
  );
}

const dayWord = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

export function TestStatus({ test }: { test: Pick<TestLike, "status" | "days"> }) {
  const live = test.status === "live";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium",
        live ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-muted text-muted-foreground",
      )}
    >
      {live && <LiveDot />}
      {live ? `Live · ${dayWord(test.days)}` : `Ended · ran ${dayWord(test.days)}`}
    </span>
  );
}

function Head({ test }: { test: AbTestShown }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <TestStatus test={test} />
        <span className="truncate text-[12px] text-muted-foreground">{test.tool}</span>
      </div>
      <h5 className="font-heading text-[15px] font-semibold leading-snug text-balance">{test.title}</h5>
    </div>
  );
}

function TestCard({ test }: { test: AbTestShown }) {
  return (
    <article className="flex flex-col gap-3 rounded-xl border p-3">
      <Head test={test} />
      <TestOutcome test={test} />
      <TestVersions test={test} />
      <TestFacts test={test} />
    </article>
  );
}

/** A test elsewhere on the store: one line until opened. */
function TestSummary({ test }: { test: AbTestShown }) {
  return (
    <details className="group/test rounded-xl border p-3">
      <summary className="flex cursor-pointer list-none flex-col gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <Head test={test} />
        <span className="text-[12px] text-muted-foreground">
          {test.pages.join(", ")} <span className="text-link group-open/test:hidden">· Show versions</span>
        </span>
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        <TestOutcome test={test} />
        <TestVersions test={test} />
        <TestFacts test={test} />
      </div>
    </details>
  );
}

/**
 * What the store kept once the test ended, as our first capture of its pages after the end shows it: what we saw,
 * never a result, so never "won". `onOpen` opens the block that showed it, where the view can open blocks.
 */
export function TestOutcome({ test, onOpen }: { test: Pick<TestLike, "outcome" | "variations">; onOpen?: (block: AbTestBlock) => void }) {
  const o = test.outcome;
  const v = o?.variation != null ? test.variations[o.variation] : undefined;
  if (!o || (o.kind === "shipped" && !v)) return null;
  const shipped = o.kind === "shipped";
  const when = day(o.block.capturedAt);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
      <span
        title="What our first capture after the test showed. We can't see results."
        className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-medium", shipped ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}
      >
        <PackageCheck aria-hidden className="size-3.5" />
        {shipped ? `Shipped version ${letterOf(o.variation!)}` : "Kept the original"}
      </span>
      <span className="min-w-0 text-muted-foreground text-pretty">
        {shipped ? `“${v!.name}” was on the page in our first capture after the test, ${when}.` : `The page was as before in our first capture after the test, ${when}.`}
      </span>
      {onOpen && (
        <button
          type="button"
          onClick={() => onOpen(o.block)}
          className="inline-flex items-center gap-1 rounded-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11"
        >
          Open that block <ArrowRight aria-hidden className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** How a version fared once the test ended: shipped, or kept as the original. */
const fateOf = (outcome: AbOutcome | null, i: number): AbOutcome["kind"] | null => (outcome && outcome.variation === i ? outcome.kind : null);

/** The first text a variation shows instead of the page's own, and the page's own text it replaces. */
function texts(variations: AbVariationShown[]) {
  for (const v of variations) {
    for (const c of v.changes) if (c.kind === "text" && c.to[0] && c.from[0]) return { from: c.from[0], to: c.to[0] };
  }
  return null;
}

const letterOf = (i: number) => String.fromCharCode(65 + (i % 26));
const shareOf = (n: number) => `${Math.round(n * 10) / 10}%`;

/** Columns for versions side by side: two from a small screen up, three or four only where there is room. */
const SIDE_COLUMNS: Record<number, string> = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-2 xl:grid-cols-3", 4: "sm:grid-cols-2 xl:grid-cols-4" };

/** The versions, one under the other in the panel, or side by side (`side`) where there is room for them. */
export function TestVersions({ test, side = false }: { test: Pick<TestLike, "variations" | "captured" | "outcome" | "picturedAt">; side?: boolean }) {
  const pair = texts(test.variations);
  const pictured = test.variations.some((v) => v.picture);
  const described = test.variations.some((v) => v.described);
  return (
    <div className="flex flex-col gap-1.5">
      <ol aria-label="Versions" className={side ? cn("grid gap-3", SIDE_COLUMNS[Math.min(test.variations.length, 4)]) : "flex flex-col gap-2"}>
        {test.variations.map((v, i) => (
          <li key={i} className={side ? "flex" : undefined}>
            <Version v={v} letter={letterOf(i)} pair={pair} captured={test.captured === i} fate={fateOf(test.outcome, i)} large={side} />
          </li>
        ))}
      </ol>
      {pictured && (
        <p className="text-[11px] text-muted-foreground text-pretty">
          {test.picturedAt
            ? <>Pictured by Blimp on {day(test.picturedAt)}, while the test was live: we showed each version in our own browser, on the page we captured that day or opened once per version with the testing tool&apos;s preview link. Our visits were never reported to the test.</>
            : "Pictured by Blimp: we showed each version in our own browser, on the page we captured or opened once per version with the testing tool's preview link. Our visits were never reported to the test."}
        </p>
      )}
      {described && (
        <p className="text-[11px] text-muted-foreground text-pretty">
          Described by AI from the test&apos;s own settings: the code and styles each version adds, read and put in plain words.
        </p>
      )}
    </div>
  );
}

/** What a version does, in plain words (platform's ab-describe): a sentence, then each part of the page and what happens to it. */
function Described({ d }: { d: AbDescribedShown }) {
  return (
    <div className="flex flex-col gap-1.5">
      {d.summary && <p className="text-[13px] leading-snug text-pretty">{d.summary}</p>}
      {d.items.length > 0 && (
        <details open>
          <summary className="cursor-pointer select-none text-[12px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground">
            What it changes
          </summary>
          <ul className="mt-1.5 flex flex-col gap-1.5 border-l pl-2.5 text-[12px]">
            {d.items.map((item, i) => (
              <li key={i} className="flex flex-col gap-0.5">
                <span className="font-medium">{item.part}</span>
                <span className="text-muted-foreground text-pretty">
                  {item.change}
                  {item.colors.flatMap((c) => hexColor(c) ?? []).map((c) => (
                    <span
                      key={c}
                      role="img"
                      aria-label={`colour ${c}`}
                      title={c}
                      className="ml-1.5 inline-block size-3 translate-y-0.5 rounded-full border border-foreground/20"
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** A version as Blimp pictured it; opens the full picture. `large` where versions sit side by side. */
function Picture({ picture, label, large }: { picture: NonNullable<AbVariationShown["picture"]>; label: string; large: boolean }) {
  return (
    <a
      href={assetUrl(picture.src)}
      target="_blank"
      rel="noopener noreferrer"
      title="Open the full picture"
      className="block overflow-hidden rounded-md border bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- a capture picture, sized by its own width and height */}
      <img
        src={assetUrl(picture.thumb ?? picture.src)}
        alt={label}
        width={picture.width ?? undefined}
        height={picture.height ?? undefined}
        loading="lazy"
        decoding="async"
        className={cn("mx-auto block h-auto w-auto max-w-full", large ? "max-h-[28rem]" : "max-h-64")}
      />
    </a>
  );
}

function Version({ v, letter, pair, captured, fate, large }: {
  v: AbVariationShown; letter: string; pair: { from: string; to: string } | null; captured: boolean; fate: AbOutcome["kind"] | null; large: boolean;
}) {
  const own = v.changes.find((c) => c.kind === "text");
  // What this version reads: its own text, or, for the control, the page's own text the others replace.
  const reads = own?.kind === "text" && own.to[0] ? own.to[0] : v.control && pair ? pair.from : null;
  // Marked against the other side: the control against the first variation, a variation against the page's own text.
  const against = v.control ? pair?.to : (own?.kind === "text" && own.from[0]) || pair?.from;
  const diff = reads && against && against !== reads ? wordDiff(against, reads) : null;
  const notes = v.changes.flatMap((c) => (c.kind === "note" ? [c.text] : []));
  const more = v.changes.filter((c) => c.kind === "text").length - (own ? 1 : 0);
  return (
    <div className={cn("flex w-full flex-col gap-2 rounded-lg border bg-muted/30 p-2.5", captured && "border-primary/50 bg-primary/5")}>
      <div className="flex items-center gap-2 text-[12px]">
        <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-foreground text-[11px] font-semibold text-background">{letter}</span>
        <span className="min-w-0 flex-1 truncate font-medium" title={v.name}>
          <span className="sr-only">Version {letter}: </span>
          {v.name}
        </span>
        {v.control && !/control/i.test(v.name) && <span className="shrink-0 text-muted-foreground">Control</span>}
        {v.share !== null && <span className="shrink-0 font-mono text-[12px] text-muted-foreground tabular-nums">{shareOf(v.share)}</span>}
      </div>
      {v.share !== null && (
        <div aria-hidden className="h-1 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-foreground/70" style={{ width: `${Math.min(100, Math.max(0, v.share))}%` }} />
        </div>
      )}
      {v.picture && <Picture picture={v.picture} label={`Version ${letter}${reads ? `, “${reads}”` : ""}, as Blimp pictured it`} large={large} />}
      {reads ? (
        <p className="font-heading text-[14px] leading-snug text-pretty">
          {diff && diff.b.trim() ? (
            <>
              {diff.head}
              <mark className="rounded-sm bg-amber-200/70 px-0.5 text-inherit dark:bg-amber-400/30">{diff.b}</mark>
              {diff.tail}
            </>
          ) : (
            reads
          )}
        </p>
      ) : v.control && !notes.length && !v.described ? (
        <p className="text-[12px] text-muted-foreground">The page as the store made it.</p>
      ) : null}
      {v.described && <Described d={v.described} />}
      {(notes.length > 0 || more > 0) && (
        <ul className="flex flex-col gap-0.5 text-[12px] text-muted-foreground">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
          {more > 0 && <li>And {more} more text change{more === 1 ? "" : "s"}</li>}
        </ul>
      )}
      {/* What the store kept says it; a capture made after the test that shows the same version would say it twice. */}
      {captured && !fate && (
        <p className="inline-flex items-center gap-1.5 text-[12px] font-medium text-primary">
          <Camera aria-hidden className="size-3.5" /> Our capture shows this version
        </p>
      )}
      {fate && (
        <p className={cn("inline-flex items-center gap-1.5 text-[12px] font-medium", fate === "shipped" ? "text-primary" : "text-muted-foreground")}>
          <PackageCheck aria-hidden className="size-3.5" /> {fate === "shipped" ? "Shipped after the test" : "Kept after the test"}
        </p>
      )}
    </div>
  );
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const day = (iso: string) => dateFormat.format(new Date(iso));

let regions: Intl.DisplayNames | null = null;
const countryName = (code: string) => {
  try {
    regions ??= new Intl.DisplayNames(["en"], { type: "region" });
    return regions.of(code) ?? code;
  } catch {
    return code;
  }
};

function visitors(a: TestLike["audience"]): string {
  const parts: string[] = [];
  if (a.countries.length) parts.push(`In ${a.countries.map(countryName).join(", ")}`);
  if (a.excludedCountries.length) parts.push(`${parts.length ? "not" : "Not"} in ${a.excludedCountries.map(countryName).join(", ")}`);
  if (a.devices.length) parts.push(`${parts.length ? "on" : "On"} ${a.devices.join(" or ")}`);
  if (a.otherRules) parts.push(`${parts.length ? "with" : "With"} ${a.otherRules} more condition${a.otherRules === 1 ? "" : "s"}`);
  return parts.length ? parts.join(", ") : "Everyone";
}

/**
 * Where it runs, for whom, the split and when it was seen: a column of label and value in the panel, one
 * line (`row`) on the store's timeline, which says the dates already (`dates` false).
 */
export function TestFacts({ test, dates = true, row = false, className }: { test: TestLike; dates?: boolean; row?: boolean; className?: string }) {
  const shares = test.variations.map((v) => v.share);
  const split = shares.length > 1 && shares.every((s) => s !== null) ? shares.map((s) => Math.round(s!)).join(" / ") : null;
  // Each label with its value; in the column they sit in the list's own grid.
  const pair = row ? "flex min-w-0 items-baseline gap-1.5" : "contents";
  return (
    <dl className={cn(row ? "flex flex-wrap gap-x-5 gap-y-1 text-[12px]" : "grid grid-cols-[64px_1fr] gap-x-3 gap-y-1.5 text-[12px]", className)}>
      <div className={pair}>
        <dt className="text-muted-foreground">Pages</dt>
        <dd className="min-w-0 break-words">{test.pages.join(", ")}</dd>
      </div>
      <div className={pair}>
        <dt className="text-muted-foreground">Visitors</dt>
        <dd>{visitors(test.audience)}</dd>
      </div>
      {split && (
        <div className={pair}>
          <dt className="text-muted-foreground">Split</dt>
          <dd className="font-mono tabular-nums">{split}</dd>
        </div>
      )}
      {dates && (
        <div className={pair}>
          <dt className="text-muted-foreground">Seen live</dt>
          <dd>
            {day(test.firstLiveAt)}
            {test.status === "live" ? `, last ${day(test.lastSeenAt)}` : ` to ${day(test.lastSeenAt)}`}
          </dd>
        </div>
      )}
    </dl>
  );
}
