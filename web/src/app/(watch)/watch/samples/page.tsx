import { notFound } from "next/navigation";
import { watchTitle, watchVisitor } from "@/server/watch-page";
import { watchSamplesOn, SAMPLE_HISTORY, SAMPLE_WITHDRAWN, sampleIdea } from "@/lib/watch-samples";
import { WatchHistoryView } from "@/components/watch-history";
import { WatchIdeaView } from "@/components/watch-idea";
import { WatchRecovery } from "@/components/watch-issue";
import { WatchStateBadge } from "@/components/watch-state";
import { WatchSignIn } from "@/components/watch-home";
import type { WatchState } from "@/contracts/api";

export const generateMetadata = () => watchTitle("Samples · Watch");
export const dynamic = "force-dynamic";

const STATES: WatchState[] = ["baseline", "changed", "quiet", "pending", "missed", "unsure", "waiting", "paused", "unavailable"];

/**
 * /watch/samples · every state of a week, a history and the example cards, on made-up stores (W04). For the team on
 * this computer only: a 404 unless WATCH_UI and WATCH_SAMPLES are on, and always in a production build. Asks
 * watchAccess like every Watch page: a 404 outside the pilot, the sign-in prompt when signed out.
 */
export default async function WatchSamplesPage() {
  if (!watchSamplesOn()) notFound();
  const { user, access } = await watchVisitor();
  if (access === "off" || access === "not-invited") notFound();
  if (!user) return <WatchSignIn next="/watch/samples" />;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-10">
      <header className="flex flex-col gap-1">
        <h1 className="font-heading text-[22px] leading-tight font-extrabold tracking-[-0.03em]">Watch samples</h1>
        <p className="text-[13px] text-pretty text-muted-foreground">Made-up stores and dates, to see every state before real history arrives. Customers never see this page.</p>
      </header>
      <section aria-labelledby="states" className="flex flex-col gap-3">
        <h2 id="states" className="font-heading text-[15px] font-semibold">Every state of a week</h2>
        <div className="flex flex-wrap gap-2">
          {STATES.map((s) => <WatchStateBadge key={s} state={s} />)}
          <WatchStateBadge state="unsure" restart />
        </div>
      </section>
      <section aria-labelledby="history" className="flex flex-col gap-3">
        <h2 id="history" className="font-heading text-[15px] font-semibold">A store&apos;s history: missed weeks, a withdrawn change and a new starting point</h2>
        <div className="rounded-2xl border border-dashed p-4"><WatchHistoryView history={SAMPLE_HISTORY} back={false} /></div>
      </section>
      <section aria-labelledby="recovery" className="flex flex-col gap-3">
        <h2 id="recovery" className="font-heading text-[15px] font-semibold">A week where every check was missed</h2>
        <WatchRecovery
          week="2026-12-14"
          stores={[
            { brand: "Larkbox (made up)", lastChecked: "2026-12-08T09:10:00.000Z" },
            { brand: "Fernhall (made up)", lastChecked: null },
          ]}
        />
      </section>
      <section aria-labelledby="ideas" className="flex flex-col gap-4">
        <h2 id="ideas" className="font-heading text-[15px] font-semibold">Beside a change: an example and a test, or a reason to pass</h2>
        <WatchIdeaView idea={sampleIdea("offer")} />
        <WatchIdeaView idea={sampleIdea("section-added")} />
        <WatchIdeaView idea={SAMPLE_WITHDRAWN} />
      </section>
    </div>
  );
}
