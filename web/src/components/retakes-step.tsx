"use client";

import Link from "next/link";
import { LaterRetakes } from "@/components/later-retakes";
import { BlockQueue } from "@/components/review-queue";
import { RetakeProgress, useRetakeStatus } from "@/components/retake-watcher";
import { isActive, shortPage, type RetakeJob } from "@/lib/retake-progress";

/**
 * /review/retakes · the Retakes tile on Review (lib/review-steps.ts): every page retake in one place, wherever it was
 * pressed. First the ones left for later, with Start all, then the ones on their way in AWS (each with its step, the time left and a bar), then the ones that
 * failed and wait for Try again, however long ago, then the ones that ended in the last 20 minutes (done ones wait in
 * Incoming), then the retakes that wait in the block queue: those whose tries ran out come first, for a person to give
 * one more try or close.
 */
export function RetakesStep() {
  const status = useRetakeStatus();
  const jobs = status?.jobs ?? [];
  const going = jobs.filter((j) => isActive(j.state));
  const failed = jobs.filter((j) => j.again);
  const ended = jobs.filter((j) => !isActive(j.state) && !j.again);
  return (
    <div className="flex flex-col gap-6">
      <LaterRetakes />
      <Section title="On its way in AWS" about="Each runs by itself: queued, captured, uploaded and imported in a few minutes. Nothing to do here.">
        {!status ? (
          <div className="shimmer h-16 rounded-xl border bg-muted" aria-busy />
        ) : going.length === 0 ? (
          <Empty>Nothing is being captured again right now.</Empty>
        ) : (
          <JobList jobs={going} />
        )}
      </Section>
      {failed.length > 0 && (
        <Section title="Failed" about="The crawler could not capture these, and nothing tries them again by itself. Press Try again, or open the page’s retake below and press K to close it: a store that refuses the crawler will refuse it again.">
          <JobList jobs={failed} />
        </Section>
      )}
      {ended.length > 0 && (
        <Section
          title="Done lately"
          about={
            <>
              Ended in the last 20 minutes. A done one waits in{" "}
              <Link href="/review/incoming" className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                Incoming
              </Link>
              .
            </>
          }
        >
          <JobList jobs={ended} />
        </Section>
      )}
      <Section title="Retakes waiting" about="Pages whose 2 tries did not fix them come first: R gives one more try, K closes it. The rest are with the crawler, or failed: those say so.">
        <BlockQueue screen="retakes" />
      </Section>
    </div>
  );
}

function Section({ title, about, children }: { title: string; about: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="font-mono text-[11px] tracking-wider text-muted-foreground uppercase">{title}</h3>
      <p className="max-w-3xl text-[13px] text-pretty text-muted-foreground">{about}</p>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed p-5 text-center text-[13px] text-muted-foreground">{children}</p>;
}

/** One line per page: its newest job is the one RetakeProgress shows. */
function JobList({ jobs }: { jobs: RetakeJob[] }) {
  const seen = new Set<string>();
  const pages = jobs.filter((j) => {
    const key = `${j.host}\n${j.url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return (
    <ul className="grid gap-2 md:grid-cols-2">
      {pages.map((j) => (
        <li key={j.id} className="flex flex-col gap-1.5 rounded-xl border bg-card p-3">
          <p className="truncate font-mono text-[12px]" title={j.url}>
            {shortPage(j.host, j.url)}
          </p>
          <RetakeProgress host={j.host} url={j.url} />
        </li>
      ))}
    </ul>
  );
}
