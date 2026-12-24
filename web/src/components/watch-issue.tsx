"use client";

// One weekly issue (Competitor Watch): what changed at each store the account watches, and for a store with nothing to
// tell, why: quiet, waiting for review, missed and first checks each have their own words (lib/watch.ts). What was
// seen and what it may mean are kept apart. The account's answer about a change is private to it.

import { useState } from "react";
import Link from "next/link";
import { ChevronRight, ExternalLink, RotateCcw } from "lucide-react";
import type { WatchAnswer, WatchFeedback, WatchFinding, WatchIssue, WatchIssueStore, WatchRecommendation, WatchState } from "@/contracts/api";
import type { WatchIdea } from "@/lib/watch-samples";
import { BackLink } from "@/components/back-link";
import { StoreIcon } from "@/components/store-icon";
import { Button } from "@/components/ui/button";
import { WatchIdeaView } from "@/components/watch-idea";
import { WatchRecommendationView } from "@/components/watch-recommendation";
import { WATCH_LABEL, WatchStateBadge } from "@/components/watch-state";
import { nextWeek, viewLabel, WATCH_ANSWERS, WATCH_GOALS, watchDay } from "@/lib/watch";

/** What needs reading first. */
const ORDER = Object.keys(WATCH_LABEL) as WatchState[];
/** The answers' words when a test is offered beside the change: saving it is choosing to try it. */
const TEST_WORDS: Partial<Record<WatchAnswer, string>> = { save: "Try this test", pass: "Skip" };

/** What a week where no check worked leads with: what still holds for each store, and when we try again. */
export function WatchRecovery({ week, stores }: { week: string; stores: { brand: string; lastChecked: string | null }[] }) {
  return (
    <section aria-label="Recovery" className="flex gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-[13px]">
      <RotateCcw aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="flex min-w-0 flex-col gap-2">
        <p className="font-semibold">None of this week&apos;s checks worked, so we can&apos;t say what changed at any store.</p>
        <p className="text-pretty">This is not a quiet week. We try again in the week of {watchDay(nextWeek(week))}. Until then, the latest you can rely on is:</p>
        <ul className="flex flex-col gap-0.5">
          {stores.map((s) => (
            <li key={s.brand}><span className="font-medium">{s.brand}</span>: {s.lastChecked ? `checked ${watchDay(s.lastChecked)}` : "no check has worked yet"}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function WatchIssueView({ issue, ideas = {} }: { issue: WatchIssue; ideas?: Record<string, WatchIdea> }) {
  const [answers, setAnswers] = useState(issue.answers);
  const items = [...issue.items].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const goal = WATCH_GOALS.find((g) => g.value === issue.goal)?.label;
  const allMissed = items.length > 0 && items.every((i) => i.state === "missed");
  const recommendation = issue.recommendation ?? null;
  return (
    <article className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <BackLink fallbackHref="/watch" fallbackLabel="Watch" />
      <header className="flex flex-col gap-1">
        <p className="text-[12px] text-muted-foreground">Week of {watchDay(issue.week)}{goal && ` · Your goal: ${goal}`}</p>
        <h1 className="font-heading text-[22px] leading-tight font-extrabold tracking-[-0.03em] text-balance">{issue.title}</h1>
        <p className="text-[13px] text-muted-foreground">
          {issue.checked} of {issue.stores} {issue.stores === 1 ? "store" : "stores"} checked and reviewed. Only you can see this issue.
        </p>
      </header>
      {allMissed && <WatchRecovery week={issue.week} stores={items} />}
      <ul className="flex flex-col gap-4">
        {items.map((s) => (
          <li key={s.profileId}>
            <StoreSection store={s} issueId={issue.id} answers={answers} notes={issue.notes ?? {}} onAnswers={setAnswers} ideas={ideas} recommendation={recommendation} />
          </li>
        ))}
      </ul>
      {recommendation && recommendation.findingId === null && (
        <section aria-label="An idea from our library" className="flex flex-col gap-3">
          <div>
            <h2 className="text-[14px] font-semibold">An idea from our library</h2>
            <p className="mt-0.5 text-[13px] text-pretty text-muted-foreground">We found no change at the stores we checked this week. This example is from our library, with its own date. It says nothing about a store you watch.</p>
          </div>
          <WatchRecommendationView recommendation={recommendation} />
        </section>
      )}
      <p className="text-[12px] text-pretty text-muted-foreground">
        We report what each page showed on the day. We can&apos;t see a store&apos;s sales, so a change here is an idea to test, not proof that it works.
      </p>
    </article>
  );
}

type AnswerProps = {
  issueId: string; answers: Record<string, WatchAnswer>; notes: Record<string, string>; onAnswers: (a: Record<string, WatchAnswer>) => void;
  ideas: Record<string, WatchIdea>; recommendation: WatchRecommendation | null;
};
const NOTE_FIELD = "w-full rounded-lg border bg-background px-2.5 py-1.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 touch:text-[16px]";

function StoreSection({ store: s, ...rest }: { store: WatchIssueStore } & AnswerProps) {
  return (
    <section aria-label={s.brand} className="rounded-xl border bg-card">
      <div className="flex items-start gap-3 p-4">
        <StoreIcon host={s.host} brand={s.brand} size={28} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="text-[14px] font-semibold">{s.brand}</h2>
            {s.state !== "unavailable" && <WatchStateBadge state={s.state} />}
          </div>
          {s.state !== "unavailable" && <p className="mt-0.5 text-[12px] text-muted-foreground">{s.brand !== s.host && `${s.host} · `}{viewLabel(s.view)}{s.checkedAt && ` · Checked ${watchDay(s.checkedAt)}`}</p>}
          <p className="mt-2 text-[13px] text-pretty">{s.note}</p>
        </div>
        {s.state !== "unavailable" && (
          <Link
            href={`/watch/stores/${s.profileId}`}
            aria-label={`${s.brand}: history`}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-1 text-[12px] text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:h-11"
          >
            History <ChevronRight aria-hidden className="size-3.5" />
          </Link>
        )}
      </div>
      {s.findings.map((f) => <Finding key={f.id} finding={f} {...rest} />)}
    </section>
  );
}

function Finding({ finding: f, issueId, answers, notes, onAnswers, ideas, recommendation }: { finding: WatchFinding } & AnswerProps) {
  const idea = ideas[f.id];
  const here = recommendation?.findingId === f.id ? recommendation : null;
  const hasTest = Boolean(idea?.experiment || here?.idea);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [note, setNote] = useState(notes[f.id] ?? "");
  const [savedNote, setSavedNote] = useState(note);
  const given = answers[f.id];
  // The note goes with every answer, as it is kept with one: a changed answer would drop it otherwise.
  const say = async (answer: WatchAnswer | null) => {
    setBusy(true);
    setError(false);
    try {
      const res = await fetch(`/api/watch/issues/${issueId}/feedback`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ findingId: f.id, answer, ...(answer && note.trim() && { note: note.trim() }) } satisfies WatchFeedback),
      });
      if (!res.ok) throw new Error();
      setSavedNote(answer ? note.trim() : "");
      onAnswers(((await res.json()) as { answers: Record<string, WatchAnswer> }).answers);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 border-t p-4">
      <p className="text-[14px] font-medium text-pretty">
        {f.fact}
        {f.corrected && <span className="ml-2 text-[12px] font-normal text-muted-foreground">Corrected after review</span>}
      </p>
      {(f.before || f.after) && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
          {f.before && <><dt className="text-muted-foreground">Before{f.beforeAt && `, ${watchDay(f.beforeAt)}`}</dt><dd>{f.before}</dd></>}
          {f.after && <><dt className="text-muted-foreground">Now, {watchDay(f.afterAt)}</dt><dd className="font-medium">{f.after}</dd></>}
        </dl>
      )}
      {f.interpretation && <p className="text-[13px] text-pretty text-muted-foreground"><span className="font-medium text-foreground">Why it may matter: </span>{f.interpretation}</p>}
      {idea && <WatchIdeaView idea={idea} />}
      {here && <WatchRecommendationView recommendation={here} />}
      <div className="flex flex-wrap items-center gap-1.5">
        {WATCH_ANSWERS.map((a) => (
          <Button key={a.value} size="sm" variant="outline" active={given === a.value} aria-pressed={given === a.value} disabled={busy} onClick={() => say(given === a.value ? null : a.value)}>
            {(hasTest && TEST_WORDS[a.value]) || a.label}
          </Button>
        ))}
        <a href={f.source} target="_blank" rel="noreferrer noopener" className="ml-auto inline-flex items-center gap-1 text-[12px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
          Open the page <ExternalLink aria-hidden className="size-3" />
        </a>
      </div>
      {given && (
        <form className="grid gap-1.5" onSubmit={(e) => { e.preventDefault(); void say(given); }}>
          <label className="grid gap-1 text-[12px]">
            Your note, which only you can see
            <textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className={NOTE_FIELD} />
          </label>
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" variant="outline" disabled={busy || note.trim() === savedNote}>Save note</Button>
            {savedNote && note.trim() === savedNote && <p role="status" className="text-[12px] text-muted-foreground">Saved</p>}
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-[12px] text-destructive">Your answer was not saved. Try again.</p>}
    </div>
  );
}
