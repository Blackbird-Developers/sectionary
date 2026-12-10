"use client";

import Link from "next/link";
import { TABS, TechStack, type Tab } from "@/components/block-info";
import { BriefPanel } from "@/components/brief-panel";
import { ProOnly } from "@/components/view-limit";
import { TimeMachineControls, type TimeMachine } from "@/components/time-machine";
import { useAccess } from "@/lib/account";
import { PAGE_BRIEF_MAX_BLOCKS } from "@/lib/brief-limits";
import { cn } from "@/lib/utils";
import { labelFor, topOf, typeOf, PAGE_TYPE_LABEL, type Block } from "@/lib/blocks";
import { platformLabel } from "@/lib/stores";
import { bucketFor, COLOUR_LABEL } from "@/lib/colour";
import type { ProfilePage } from "@/lib/site-profile";
import type { PageBlocks } from "@/components/page-viewer";
import type { Viewport } from "@/contracts/block";

// What the page viewer's "More info" panel shows: the block viewer's tabs, for
// a whole page. Details: its store, type, title and address, when it was
// captured, how many blocks it has on each viewport and how big it is, its
// colours, the blocks on it in page order (each opens in the block viewer,
// where blocks open) and its tech stack. Copy as brief: Claude writes a brief
// of the whole page. Time machine: its full-page captures compared, drawn
// where the page was (the controls are here).

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** The most colour swatches shown; a long page repeats its colours. */
const MAX_COLOURS = 12;

/** The page's size in CSS pixels on one viewport: its widest block, and where its lowest block ends. */
function pageSize(blocks: Block[]): { w: number; h: number } | null {
  if (blocks.length === 0) return null;
  const w = Math.max(...blocks.map((b) => b.w));
  const tops = blocks.map(topOf);
  const h = tops.every((t) => t !== undefined)
    ? Math.max(...blocks.map((b, i) => tops[i]! + b.h))
    : blocks.reduce((sum, b) => sum + b.h, 0);
  return { w, h: Math.round(h) };
}

/** The block backgrounds of the page in page order, each colour once. */
function coloursOf(blocks: Block[]): string[] {
  const seen = new Set<string>();
  for (const b of blocks) if (b.bg && !seen.has(b.bg.toLowerCase())) seen.add(b.bg.toLowerCase());
  return [...seen].slice(0, MAX_COLOURS);
}

export function PageInfoPanel({
  page,
  blocks,
  viewport,
  store,
  onBlock,
  tab,
  onTab,
  tm,
}: {
  page: ProfilePage;
  /** Its blocks per viewport; null while they load. */
  blocks: PageBlocks | null;
  /** The viewport the page is shown at: the block list, size and colours are this one's. */
  viewport: Viewport;
  /** The store the page belongs to. */
  store: string;
  /** Open block `at` of the shown viewport. Left out where blocks do not open (a review). */
  onBlock?: (at: number) => void;
  tab: Tab;
  onTab: (tab: Tab) => void;
  /** The page's time machine; the history tab needs it. */
  tm: TimeMachine | null;
}) {
  const access = useAccess();
  const list = blocks?.[viewport] ?? [];
  const first = blocks ? (blocks.desktop[0] ?? blocks.mobile[0] ?? null) : null;
  const pageLabel = PAGE_TYPE_LABEL[page.type] ?? page.type;
  const path = page.url.replace(/^https?:\/\/[^/]+/, "") || "/";
  const size = pageSize(list);
  const colours = coloursOf(list);
  const loading = blocks === null;
  const view = viewport === "mobile" ? "mobile" : "desktop";

  return (
    <>
      <div role="tablist" aria-label="Page tools" className="flex gap-1 border-b px-3 py-1.5">
        {TABS.map(([t, l]) => (
          <button
            key={t}
            role="tab"
            type="button"
            id={`page-tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`page-panel-${t}`}
            onClick={() => onTab(t)}
            className={cn(
              "rounded-md px-2 py-1 text-[12px] text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11",
              tab === t && "bg-muted text-foreground",
            )}
          >
            {l}
          </button>
        ))}
      </div>
      {tab === "brief" && (
        <div role="tabpanel" id="page-panel-brief" aria-labelledby="page-tab-brief" className="flex min-h-0 flex-1 flex-col">
          {access.can("brief") && access.signedIn ? (
            list.length > 0 ? (
              // The page as shown: this viewport's blocks, top to bottom.
              <BriefPanel page={{ key: `${page.key} ${viewport}`, blockIds: list.slice(0, PAGE_BRIEF_MAX_BLOCKS).map((b) => b.id) }} />
            ) : (
              <p className="px-4 py-3 text-[12px] text-muted-foreground">
                {loading ? "Loading the page's blocks…" : `No blocks were cut from the ${view} capture of this page, so there is nothing to brief.`}
              </p>
            )
          ) : access.can("brief") ? (
            // With the plan gates off everyone may write briefs, but each is a paid Claude call, so it takes an account.
            <ProOnly title="Sign in to copy a brief" signedIn={false} action="Sign in">
              A ready-to-paste brief of this whole page, section by section, for Claude Code, Cursor or a designer.
            </ProOnly>
          ) : (
            <ProOnly title="Copy as brief comes with Pro" signedIn={access.signedIn}>
              A ready-to-paste brief of this whole page, section by section, for Claude Code, Cursor or a designer. Included in Pro and in the 7-day trial.
            </ProOnly>
          )}
        </div>
      )}
      {tab === "history" && (
        <div role="tabpanel" id="page-panel-history" aria-labelledby="page-tab-history" className="flex min-h-0 flex-1 flex-col">
          {!access.can("history") ? (
            <ProOnly title="The time machine comes with Pro" signedIn={access.signedIn}>
              See how this page changed across every capture, side by side or as an overlay. Included in Pro and in the 7-day trial.
            </ProOnly>
          ) : tm ? (
            <TimeMachineControls tm={tm} />
          ) : (
            <p className="px-4 py-3 text-[12px] text-muted-foreground">
              {loading ? "Loading the page's blocks…" : `The ${view} capture of this page has no blocks, so its history cannot be found.`}
            </p>
          )}
        </div>
      )}
      {tab === "details" && (
    <div role="tabpanel" id="page-panel-details" aria-labelledby="page-tab-details">
      <dl className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-2.5 px-4 py-4 text-[13px]">
        <dt className="text-muted-foreground">Site</dt>
        <dd className="min-w-0">
          <Link
            href={`/sites/${encodeURIComponent(store)}`}
            className="block truncate rounded-sm underline-offset-4 outline-none hover:text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:-my-3 touch:py-3"
            title={`${store}: tech stack and every captured page`}
          >
            {store}
          </Link>
        </dd>
        <dt className="text-muted-foreground">Page</dt>
        <dd className="min-w-0">
          {pageLabel}
          {page.title && <span className="block text-[12px] break-words text-muted-foreground">{page.title}</span>}
        </dd>
        <dt className="text-muted-foreground">Address</dt>
        <dd className="min-w-0 font-mono text-[12px] break-all">{path}</dd>
        <dt className="text-muted-foreground">Captured</dt>
        <dd>{page.capturedAt ? dateFormat.format(new Date(page.capturedAt)) : <span className="text-muted-foreground">Date unknown</span>}</dd>
        <dt className="text-muted-foreground">Blocks</dt>
        <dd className="tabular-nums">
          {loading ? (
            page.blockCount
          ) : (
            <>
              {blocks.desktop.length} desktop <span className="text-muted-foreground">·</span> {blocks.mobile.length} mobile
            </>
          )}
        </dd>
        {first && (
          <>
            <dt className="text-muted-foreground">Style</dt>
            <dd>
              {platformLabel(first.platform)}
              {first.theme ? <span className="text-muted-foreground"> · {first.theme}</span> : null}
            </dd>
          </>
        )}
        {size && (
          <>
            <dt className="text-muted-foreground">Size</dt>
            <dd className="font-mono text-[12px] tabular-nums">
              {size.w.toLocaleString("en-US")} × {size.h.toLocaleString("en-US")}
              <span className="font-sans text-muted-foreground"> {view}</span>
            </dd>
          </>
        )}
        {colours.length > 0 && (
          <>
            <dt className="text-muted-foreground">Colours</dt>
            <dd>
              <ul className="flex flex-wrap gap-1.5" aria-label={`Block colours on the ${view} page`}>
                {colours.map((c) => {
                  const bucket = bucketFor(c);
                  const name = `${bucket ? COLOUR_LABEL[bucket] : "Unknown"} ${c}`;
                  return (
                    <li key={c} title={name} aria-label={name} className="size-5 rounded-full border" style={{ background: c }} />
                  );
                })}
              </ul>
            </dd>
          </>
        )}
      </dl>

      <section aria-labelledby="page-blocks-heading" className="border-t px-4 py-3">
        <h3 id="page-blocks-heading" className="mb-2 text-[12px] font-medium">
          On this page
          {list.length > 0 && <span className="ml-1 font-mono text-[11px] font-normal text-muted-foreground tabular-nums">{list.length}</span>}
          {onBlock && list.length > 0 && <span className="font-normal text-muted-foreground"> · tap one to open it</span>}
        </h3>
        {loading ? (
          <ul aria-label="Loading the blocks" className="flex flex-col gap-1.5">
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="h-8 animate-pulse rounded-md bg-muted" />
            ))}
          </ul>
        ) : list.length === 0 ? (
          <p className="text-[12px] text-muted-foreground">No blocks were cut from the {view} capture of this page.</p>
        ) : (
          <ol className="-mx-2 flex flex-col">
            {list.map((b, i) => {
              const inner = (
                <>
                  <span className="w-5 shrink-0 text-right font-mono text-[11px] text-muted-foreground tabular-nums">{i + 1}</span>
                  <span aria-hidden className="size-3 shrink-0 rounded-full border" style={{ background: b.bg }} />
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="truncate">{labelFor(typeOf(b))}</span>
                    {b.headline && <span className="truncate text-[11px] text-muted-foreground">{b.headline}</span>}
                  </span>
                </>
              );
              const cls = "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px]";
              return (
                <li key={b.id}>
                  {onBlock ? (
                    <button
                      type="button"
                      onClick={() => onBlock(i)}
                      className={cn(cls, "outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11")}
                    >
                      {inner}
                    </button>
                  ) : (
                    <div className={cls}>{inner}</div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {first && <TechStack block={first} counts={null} />}
    </div>
      )}
    </>
  );
}
