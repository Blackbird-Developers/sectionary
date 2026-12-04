import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { currentUser } from "@/server/auth";
import { database } from "@/server/db";
import { latestLessons, recentRuns, type RunRow } from "@/server/learner-run";
import type { Count, Lessons } from "@/lib/learner";

export const metadata: Metadata = { title: "What the learner has learned", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * /review/lessons · staff only, like /review. What the review learner has learned from the team's
 * decisions (lib/learner.ts): it runs once a day in the app, and the newest finished run's lessons
 * are shown. Nothing here changes anything: the fixes it proposes wait for a person.
 */
export default async function LessonsPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  const sql = database();
  // Before migration 24 there is no table: the page says nothing has been learned yet.
  const [lessons, runs] = await Promise.all([latestLessons(sql).catch(() => null), recentRuns(sql, 10).catch((): RunRow[] => [])]);
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-8 py-4 text-[14px] leading-relaxed">
      <header className="flex flex-col gap-2">
        <Link href="/review" className="inline-flex w-fit items-center gap-1 rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <ArrowLeft className="size-3.5" aria-hidden /> Review blocks
        </Link>
        <h1 className="font-heading text-[24px] font-extrabold tracking-[-0.03em]">What the learner has learned</h1>
        <p className="text-muted-foreground">
          {lessons
            ? `From ${lessons.stats.decisions} review decisions by ${lessons.stats.people.join(", ") || "nobody"}. It has read ${lessons.learnedFrom} of them so far, for $${lessons.runs.reduce((s, r) => s + r.usd, 0).toFixed(2)} in all.`
            : "Nothing learned yet."}{" "}
          It learns once a day from what the team flags, hides, retakes, rejects and keeps, and from whether retakes worked. It never reviews a block itself. The fixes it proposes wait for a person to approve them.
        </p>
      </header>
      {lessons ? <LessonsBody lessons={lessons} /> : null}
      <Section title="Runs">
        {runs.length ? (
          <Table head={["When", "How", "Result", "Decisions", "Cost", "Note"]} rows={runs.map((r) => [
            r.startedAt.slice(0, 16).replace("T", " "), r.trigger, r.status, String(r.decisionsRead), `$${r.usd.toFixed(2)}`, r.message ?? "",
          ])} />
        ) : <Empty>No runs yet.</Empty>}
      </Section>
    </div>
  );
}

function LessonsBody({ lessons: l }: { lessons: Lessons }) {
  const s = l.stats;
  return (
    <>
      {l.summary ? (
        <Section title="Latest">
          <p>{l.summary}</p>
        </Section>
      ) : null}

      <Section title="Why blocks come out bad">
        {l.causes.length ? (
          <div className="flex flex-col gap-3">
            {l.causes.map((c) => (
              <article key={c.id} className="flex flex-col gap-1.5 rounded-xl border p-4">
                <h3 className="font-heading text-[16px] font-semibold">{c.title}</h3>
                <p className="text-[12px] text-muted-foreground">
                  Seen {c.seen} time{c.seen === 1 ? "" : "s"} · {c.issue} · {c.confidence} confidence · last {day(c.lastSeen)}
                </p>
                <p><Label>What goes wrong</Label> {c.whatGoesWrong}</p>
                <p><Label>Likely cause</Label> {c.likelyCause}</p>
                <p><Label>Proposed fix ({c.fix.where})</Label> {c.fix.change}</p>
                {c.stores.length ? <p className="text-[13px] text-muted-foreground">Stores: {c.stores.join(", ")}</p> : null}
                {c.examples.length ? <p className="text-[12px] text-muted-foreground">Examples: {c.examples.join(", ")}</p> : null}
              </article>
            ))}
          </div>
        ) : <Empty>Nothing yet.</Empty>}
      </Section>

      <Section title="Store notes for retakes" note="npm run retakes prints these beside each store.">
        {l.storeNotes.length ? <Table head={["Store", "What the retake should do", "Why"]} rows={l.storeNotes.map((n) => [n.host, n.forRetake, n.note])} /> : <Empty>None yet.</Empty>}
      </Section>

      <Section title="How the team decides">
        {l.teamRules.length ? (
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {l.teamRules.map((r) => <li key={r.id}>{r.rule} <span className="text-[12px] text-muted-foreground">(seen {r.seen})</span></li>)}
          </ul>
        ) : <Empty>Nothing yet.</Empty>}
      </Section>

      <Section title="Types people correct">
        {l.taggerFixes.length ? <Table head={["Tagger said", "People said", "Seen", "The tagger should be told"]} rows={l.taggerFixes.map((t) => [t.from, t.to, String(t.seen), t.suggestion])} /> : <Empty>None yet.</Empty>}
      </Section>

      <Section title="Questions for the team">
        {l.questions.length ? <ul className="flex list-disc flex-col gap-1 pl-5">{l.questions.map((q) => <li key={q}>{q}</li>)}</ul> : <Empty>None.</Empty>}
      </Section>

      <Section title="Numbers">
        <ul className="flex flex-col gap-1 text-[13px]">
          <li>Decisions: {s.decisions} ({counts(s.byAction)}). Undone: {s.undone}. With a comment: {s.withComment}. AI decisions overturned: {s.overturnedAi}.</li>
          <li>Problems by issue: {counts(s.byIssue)}.</li>
          <li>By page type: {counts(s.problemsByPageType)}. By device: {counts(s.problemsByViewport)}.</li>
          <li>By how the page was cut: {counts(s.problemsByStrategy)}.</li>
          <li>By block type: {counts(s.problemsBySection)}.</li>
          <li>Stores with the most problems: {counts(s.problemsByStore)}.</li>
          <li>Retakes: {counts(s.retakeOutcomes ?? [])}. Did not work, by issue: {counts(s.failedRetakesByIssue ?? [])}.</li>
          <li>Parts marked: {counts(s.markedParts ?? [])}.</li>
          <li>Store verdicts: {counts(s.siteVerdicts ?? [])}. Pages decided in Incoming: {counts(s.incoming ?? [])}.</li>
        </ul>
      </Section>
    </>
  );
}

const day = (iso: string) => iso.slice(0, 10);
const counts = (c: Count[]) => (c.length ? c.map(([k, n]) => `${k} ${n}`).join(", ") : "none");

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="font-heading text-[18px] font-bold tracking-[-0.02em]">{title}</h2>
        {note ? <p className="text-[12px] text-muted-foreground">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

const Label = ({ children }: { children: React.ReactNode }) => <span className="font-semibold">{children}:</span>;
const Empty = ({ children }: { children: React.ReactNode }) => <p className="text-muted-foreground">{children}</p>;

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full text-left text-[13px]">
        <thead className="bg-muted/50 text-muted-foreground">
          <tr>{head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t align-top">{r.map((c, j) => <td key={j} className="px-3 py-2">{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
