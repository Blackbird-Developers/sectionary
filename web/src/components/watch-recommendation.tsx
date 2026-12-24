// The issue's one idea (WatchRecommendation, contracts/api.ts): a dated example from a store in another category and one
// test to try, or why there is none (Competitor Watch). Drawn apart from the change itself, so what was seen and what it
// may be worth trying never read as one. The same look as the sample cards (components/watch-idea.tsx).

import { FlaskConical, Lightbulb } from "lucide-react";
import type { WatchRecommendation } from "@/contracts/api";
import { watchDay } from "@/lib/watch";

const MadeUp = () => <span className="rounded-full border border-dashed px-1.5 py-px text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Made-up sample</span>;

export function WatchRecommendationView({ recommendation: { idea, reason, madeUp } }: { recommendation: WatchRecommendation }) {
  if (!idea) return <p className="rounded-lg border border-dashed p-3 text-[13px] text-pretty text-muted-foreground">{reason} There is no test to try with this change.</p>;
  const { source: s, experiment: t } = idea;
  const rows: [string, string][] = [
    ["Change", t.change], ["Keep the same", t.holdFixed.join(", ")], ["Measure", t.metric], ["Downside", t.downside], ["When to skip", t.skip],
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <section aria-label="Example from another store" className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-[13px]">
        <p className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold">
          <Lightbulb aria-hidden className="size-3.5" /> Seen elsewhere {madeUp && <MadeUp />}
        </p>
        <p className="text-[12px] text-muted-foreground">{s.brand} · {s.category} · {watchDay(s.observedAt)}</p>
        <blockquote className="border-l-2 pl-2.5">
          <p className="font-medium text-pretty">{s.headline}</p>
          <p className="mt-0.5 text-pretty text-muted-foreground">{s.evidence}</p>
        </blockquote>
        <p className="text-pretty"><span className="font-medium">The shopper&apos;s question: </span>{idea.question} {idea.connection}</p>
        <p className="text-[12px] text-pretty text-muted-foreground">{idea.limit}</p>
      </section>
      <section aria-label="A test to try" className="flex flex-col gap-2 rounded-lg border p-3 text-[13px]">
        <p className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold">
          <FlaskConical aria-hidden className="size-3.5" /> One test to try {madeUp && <MadeUp />}
        </p>
        <dl className="grid gap-1.5">
          {rows.map(([name, words]) => (
            <div key={name}><dt className="inline text-muted-foreground">{name}: </dt><dd className={name === "Measure" ? "inline font-medium" : "inline"}>{words}</dd></div>
          ))}
        </dl>
      </section>
    </div>
  );
}
