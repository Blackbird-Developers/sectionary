// Beside a change in the weekly issue: a dated example from a store in another category, and one test to try or a
// reason to pass (Competitor Watch, W04). Made-up until W18 serves checked examples, and marked so on the page.

import { ExternalLink, FlaskConical, Lightbulb } from "lucide-react";
import type { WatchIdea } from "@/lib/watch-samples";
import { watchDay } from "@/lib/watch";

const Sample = () => <span className="rounded-full border border-dashed px-1.5 py-px text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Made-up sample</span>;

export function WatchIdeaView({ idea, sample = true }: { idea: WatchIdea; sample?: boolean }) {
  const { example: e, experiment: t } = idea;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {e && (e.withdrawnAt ? (
        <section aria-label="Example from another store" className="rounded-lg border border-dashed p-3 text-[13px] text-muted-foreground">
          <p>The example we showed here was withdrawn on {watchDay(e.withdrawnAt)}.</p>
        </section>
      ) : (
        <section aria-label="Example from another store" className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-[13px]">
          <p className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold">
            <Lightbulb aria-hidden className="size-3.5" /> Seen elsewhere {sample && <Sample />}
          </p>
          <p className="text-[12px] text-muted-foreground">{e.brand} · {e.category} · {watchDay(e.seenAt)}</p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            {e.before === null ? (
              <><dt className="text-muted-foreground">Used</dt><dd className="font-medium">{e.after}</dd></>
            ) : (
              <><dt className="text-muted-foreground">Before</dt><dd>{e.before}</dd>
              <dt className="text-muted-foreground">After</dt><dd className="font-medium">{e.after}</dd></>
            )}
          </dl>
          <p className="text-pretty"><span className="font-medium">Same decision: </span>{e.decision}</p>
          <p className="text-[12px] text-pretty text-muted-foreground">{e.limit}</p>
          <a href={e.source} target="_blank" rel="noreferrer noopener" className="inline-flex w-fit items-center gap-1 text-[12px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
            Source <ExternalLink aria-hidden className="size-3" />
          </a>
        </section>
      ))}
      {t ? (
        <section aria-label="A test to try" className="flex flex-col gap-2 rounded-lg border p-3 text-[13px]">
          <p className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold">
            <FlaskConical aria-hidden className="size-3.5" /> {t.title} {sample && <Sample />}
          </p>
          <dl className="grid gap-1.5">
            <div><dt className="inline text-muted-foreground">Change: </dt><dd className="inline">{t.change}</dd></div>
            <div><dt className="inline text-muted-foreground">Keep the same: </dt><dd className="inline">{t.keep}</dd></div>
            <div><dt className="inline text-muted-foreground">Measure: </dt><dd className="inline font-medium">{t.metric}</dd></div>
            <div><dt className="inline text-muted-foreground">Downside: </dt><dd className="inline">{t.downside}</dd></div>
            {t.skipIf && <div><dt className="inline text-muted-foreground">Skip it if: </dt><dd className="inline">{t.skipIf}</dd></div>}
          </dl>
        </section>
      ) : idea.pass ? (
        <p className="rounded-lg border border-dashed p-3 text-[13px] text-pretty text-muted-foreground">{idea.pass}</p>
      ) : null}
    </div>
  );
}
