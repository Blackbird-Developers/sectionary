"use client";

// Staff review of Competitor Watch's weekly checks (/review/watch, migration 61). Each check shows both pages as they
// were read and, where the check took one, as they were pictured (migration 72), so a cookie notice or a half-loaded
// page is caught before a customer sees it; each change is approved, corrected or dismissed, and then the check itself is approved or rejected.
// Every decision needs a reason: the common ones are a click, and any can be written.
//
// Each check is a guide read from top to bottom (components/review-step-guide.tsx, as the other review panels):
// 1 compare the pages, 2 decide on each change, 3 say whether the check is sound, 4 approve or reject. Every step says
// whether it is still needed, and the button stays grey until it can go, saying what is missing.

import { useId, useRef, useState, type ReactNode } from "react";
import { Check, ExternalLink, PencilLine, X } from "lucide-react";
import type { WatchCheckDecision, WatchFindingChange, WatchFindingDecision, WatchReviewItem, WatchReviewQueue, WatchSeen } from "@/contracts/api";
import { StoreIcon } from "@/components/store-icon";
import { Button } from "@/components/ui/button";
import { scrollToBox, ShotCrop, ShotPane, type ShotMark } from "@/components/watch-shots";
import { ChoiceCard, StepGuide, SubmitStep, type GuideStep } from "@/components/review-step-guide";
import { viewLabel, watchDay } from "@/lib/watch";
import { CONNECTION_LENGTH } from "@/lib/watch-questions";
import { cn } from "@/lib/utils";

const FIELD = "w-full rounded-lg border bg-background px-2.5 py-1.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 touch:text-[16px]";
const WHY: Record<WatchFindingDecision["decision"], string[]> = {
  approve: ["Seen on both pages", "A real change to the offer", "A real change to the message"],
  correct: ["The words were unclear", "The fact was wrong", "The reading said too much"],
  dismiss: ["Rotating content", "Read wrongly from the page", "Too small to matter", "Looks personalised"],
};
const WHY_CHECK = ["Both pages loaded in full", "Part of the page is missing", "A notice covers the page", "Not the store's normal page"];
const DECISIONS: { value: WatchFindingDecision["decision"]; label: string; about: string; icon: ReactNode }[] = [
  { value: "approve", label: "Approve", about: "It is on the page, and these words say it right.", icon: <Check /> },
  { value: "correct", label: "Correct", about: "It is real, but the words need fixing first.", icon: <PencilLine /> },
  { value: "dismiss", label: "Dismiss", about: "Not a real change, or too small to tell anyone.", icon: <X /> },
];
const said = (reason: string) => reason.trim().length >= 3;
type Topic = { question: string; connection: string };
/** No question is fine; one that is picked needs its sentence. */
const topicSaid = (t: Topic) => !t.question || t.connection.trim().length >= CONNECTION_LENGTH.min;
const topicOf = (t: Topic) => (t.question ? { question: t.question, connection: t.connection } : null);

async function send(path: string, body: WatchCheckDecision | WatchFindingChange): Promise<WatchReviewQueue> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const answer = (await res.json().catch(() => null)) as (WatchReviewQueue & { error?: string }) | null;
  // A 404 here means the browser is no longer signed in as staff, most often after signing in as someone else in another tab.
  if (res.status === 404) throw new Error("Not saved: this browser is no longer signed in as staff. Sign in as staff again, then reload this page.");
  if (!res.ok || !answer) throw new Error(`${answer?.error ?? "That was not saved. Try again in a moment."}${res.status === 409 ? " Reload the page to see how it stands." : ""}`);
  return answer;
}

export function WatchReview({ first }: { first: WatchReviewQueue }) {
  const [queue, setQueue] = useState(first);
  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="waiting" className="flex flex-col gap-3">
        <h2 id="waiting" className="font-heading text-[15px] font-semibold">Waiting <span className="font-normal text-muted-foreground tabular-nums" role="status">{queue.waiting.length}</span></h2>
        {queue.waiting.length === 0 && <p className="rounded-lg border border-dashed p-8 text-center text-[13px] text-muted-foreground">Nothing waits for review.</p>}
        {/* Keyed by its changes too: a later week is compared again when an earlier one is approved, and starts afresh. */}
        {queue.waiting.map((c) => <CheckCard key={`${c.id} ${c.findings.map((f) => f.id).join()}`} check={c} questions={queue.questions} onQueue={setQueue} />)}
      </section>
      <section aria-labelledby="approved" className="flex flex-col gap-3">
        <h2 id="approved" className="font-heading text-[15px] font-semibold">Approved changes</h2>
        {queue.approved.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">None yet. Approved changes stay here, to correct or withdraw.</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {queue.approved.map((f) => <ApprovedRow key={`${f.id} ${f.fact}`} finding={f} questions={queue.questions} onQueue={setQueue} />)}
          </ul>
        )}
      </section>
    </div>
  );
}

type Draft = Topic & { decision: WatchFindingDecision["decision"] | null; reason: string; fact: string; interpretation: string };
const decided = (d: Draft) => Boolean(d.decision) && said(d.reason) && Boolean(d.fact.trim()) && (d.decision === "dismiss" || topicSaid(d));

function CheckCard({ check: c, questions, onQueue }: { check: WatchReviewItem; questions?: readonly string[]; onQueue: (q: WatchReviewQueue) => void }) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(c.findings.map((f) => [f.id, { decision: null, reason: "", fact: f.fact, interpretation: f.interpretation ?? "", question: "", connection: "" }])));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A picture that does not load takes every picture of this check away: the words are still all there.
  const [broken, setBroken] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const beforeFrame = useRef<HTMLDivElement>(null), afterFrame = useRef<HTMLDivElement>(null), pictures = useRef<HTMLDivElement>(null);
  const shot = broken ? null : c.shot ?? null, beforeShot = broken ? null : c.beforeShot ?? null;
  const fail = () => setBroken(true);
  const marks = (side: "beforeBox" | "afterBox"): ShotMark[] => c.findings.flatMap((f, i) => (f[side] ? [{ n: i + 1, label: f.fact, box: f[side]! }] : []));
  const show = (n: number, from: "change" | "picture") => {
    const f = c.findings[n - 1];
    setActive(n);
    // The page first, then the frames: moving the page afterwards would cut a frame's own scroll short.
    if (from === "change") pictures.current?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    if (beforeShot && f?.beforeBox) scrollToBox(beforeFrame.current, beforeShot, f.beforeBox);
    if (shot && f?.afterBox) scrollToBox(afterFrame.current, shot, f.afterBox);
  };
  const left = c.findings.filter((f) => !decided(drafts[f.id])).length;

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const findings = c.findings.map((f): WatchFindingDecision => {
        const d = drafts[f.id];
        return { id: f.id, decision: d.decision!, reason: d.reason, ...(d.decision === "correct" && { fact: d.fact, interpretation: d.interpretation || null }), ...(d.decision !== "dismiss" && d.question && { topic: topicOf(d) }) };
      });
      onQueue(await send(`/api/reviews/watch/${c.id}`, approve ? { approve, reason, findings } : { approve, reason }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const waiting = c.behind;
  const differ = c.previousAt ? c.after.filter((x) => !c.before.some((y) => y.text === x.text)).length : 0;
  const pages: GuideStep = {
    key: "pages", title: "Compare the two pages", state: waiting ? "waiting" : "optional",
    hint: `${c.previousAt
      ? "Read both pages side by side. A blue block reads differently. Products in a grid, menus and cookie notices are left out of the comparison on purpose."
      : "The first check of this store: there is no earlier page to compare with."}${shot ? " Look at the picture too: a notice over the page, or a page that only half loaded, is a reason to reject." : ""}`,
    body: (
      <div className="flex flex-col gap-3">
      {shot && (
        <div ref={pictures} className={cn("grid scroll-mt-4 gap-3", beforeShot && "sm:grid-cols-2")}>
          {beforeShot && (
            <ShotPane shot={beforeShot} title="Before" when={c.previousAt && watchDay(c.previousAt)} frameRef={beforeFrame} marks={marks("beforeBox")} active={active} onPick={(n) => show(n, "picture")} onError={fail}
              alt={`${c.brand}'s page as it was pictured${c.previousAt ? ` on ${watchDay(c.previousAt)}` : " before"}`} />
          )}
          <ShotPane shot={shot} title={beforeShot ? "Now" : "The page this week"} when={watchDay(c.seenAt)} frameRef={afterFrame} marks={marks("afterBox")} active={active} onPick={(n) => show(n, "picture")} onError={fail}
            chip="Not shown to customers yet" alt={`${c.brand}'s page as it was pictured on ${watchDay(c.seenAt)}`} />
        </div>
      )}
      <details className="group rounded-lg border">
        <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span>{shot ? "Show both pages as words" : "Show both pages"}{c.previousAt && <span className="font-normal text-muted-foreground"> · {differ === 0 ? "no block reads differently" : differ === 1 ? "1 block reads differently" : `${differ} blocks read differently`}</span>}</span>
          <span aria-hidden className="text-muted-foreground group-open:rotate-90">›</span>
        </summary>
        <div className={cn("grid gap-4 border-t p-3", c.previousAt && "sm:grid-cols-2")}>
          {c.previousAt && <Page title={`Before, ${watchDay(c.previousAt)}`} sections={c.before} other={c.after} />}
          <Page title={`Now, ${watchDay(c.seenAt)}`} sections={c.after} other={c.previousAt ? c.before : null} />
        </div>
      </details>
      </div>
    ),
  };
  const changeSteps: GuideStep[] = c.findings.length === 0
    ? [{ key: "changes", title: "Decide on each change", state: "skipped", hint: "No change was found, so there is nothing to decide here." }]
    : c.findings.map((f, i) => {
      const d = drafts[f.id];
      const set = (over: Partial<Draft>) => setDrafts((all) => ({ ...all, [f.id]: { ...all[f.id], ...over } }));
      const done = decided(d);
      const onBefore = beforeShot && f.beforeBox ? { shot: beforeShot, box: f.beforeBox } : null, onAfter = shot && f.afterBox ? { shot, box: f.afterBox } : null;
      return {
        key: f.id,
        title: c.findings.length === 1 ? "Decide on the change" : `Decide on change ${i + 1} of ${c.findings.length}`,
        state: waiting ? "waiting" : done ? "done" : "needed",
        hint: !d.decision ? "Is it real, and do the words say it right? Pick one, then say why." : d.decision === "correct" ? "Fix the words, then say why." : "Say why.",
        body: (
          <div role="group" aria-label={f.fact} className="flex flex-col gap-3">
            <div className="rounded-lg border bg-muted/40 p-3 text-[13px]">
              <p className="text-[14px] font-medium text-pretty">{f.fact}</p>
              {f.interpretation && <p className="mt-1 text-pretty text-muted-foreground"><span className="font-medium text-foreground">Why it may matter: </span>{f.interpretation}</p>}
              {(onBefore || onAfter) && (
                <>
                  <div className={cn("mt-3 grid gap-3", onBefore && onAfter && "sm:grid-cols-2")}>
                    {onBefore && (
                      <figure className="flex min-w-0 flex-col gap-1">
                        <figcaption className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Before</figcaption>
                        <ShotCrop {...onBefore} onError={fail} alt={`The section before the change${c.previousAt ? `, on ${watchDay(c.previousAt)}` : ""}`} />
                      </figure>
                    )}
                    {onAfter && (
                      <figure className="flex min-w-0 flex-col gap-1">
                        <figcaption className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Now</figcaption>
                        <ShotCrop {...onAfter} onError={fail} alt={`The section now, on ${watchDay(c.seenAt)}`} />
                      </figure>
                    )}
                  </div>
                  <Button size="sm" variant="outline" className="mt-2" aria-pressed={active === i + 1} onClick={() => show(i + 1, "change")}>Show on the page</Button>
                </>
              )}
            </div>
            <div role="radiogroup" aria-label="Decision" className="grid gap-1.5 sm:grid-cols-3">
              {DECISIONS.map((o) => (
                <ChoiceCard key={o.value} on={d.decision === o.value} disabled={busy} icon={o.icon} title={o.label} about={o.about}
                  onClick={() => set({ decision: o.value, reason: d.decision === o.value ? d.reason : "" })} />
              ))}
            </div>
            {d.decision === "correct" && <Words fact={d.fact} interpretation={d.interpretation} onChange={set} />}
            {questions && d.decision && d.decision !== "dismiss" && <Question questions={questions} {...d} onChange={set} />}
            {d.decision && <Reason value={d.reason} onChange={(r) => set({ reason: r })} common={WHY[d.decision]} label="Why?" />}
          </div>
        ),
      } satisfies GuideStep;
    });
  const sound: GuideStep = {
    key: "sound", title: "Is the check itself sound?", state: waiting ? "waiting" : said(reason) ? "done" : "needed",
    hint: "Did the page load in full, as the store's normal page? Pick a reason or write one.",
    body: <Reason value={reason} onChange={setReason} common={WHY_CHECK} label="Reason" />,
  };
  const steps = [pages, ...changeSteps, sound];
  const soundStep = steps.length;
  const missing = left > 0
    ? `${left === 1 ? "1 change still needs" : `${left} changes still need`} a decision and a reason.`
    : !said(reason) ? `say in step ${soundStep} whether the check is sound.` : null;
  const outcome = c.outcome === "baseline" ? "First check, nothing to compare with" : c.outcome === "unchanged" ? "No change found" : c.outcome === "not-comparable" ? "Can't be compared"
    : c.findings.length === 1 ? "1 change found" : `${c.findings.length} changes found`;

  return (
    <article aria-label={`${c.brand}, week of ${watchDay(c.week)}`} className="rounded-xl border bg-card">
      <header className="flex items-start gap-3 p-4">
        <StoreIcon host={c.host} brand={c.brand} size={28} />
        <div className="min-w-0 flex-1">
          <h3 className="text-[14px] font-semibold">{c.brand} <span className="font-normal text-muted-foreground">· week of {watchDay(c.week)}</span></h3>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            {viewLabel(c.view)} · Seen {watchDay(c.seenAt)}{c.previousAt && `, compared with ${watchDay(c.previousAt)}`}
          </p>
          <p className="mt-2 text-[13px]">{outcome}.{c.problem && ` ${c.problem}`}</p>
        </div>
        <OpenPage url={c.view.url} />
      </header>

      <div className="border-t p-4">
        <StepGuide label={`Review ${c.brand}, week of ${watchDay(c.week)}`} steps={steps} />
      </div>

      <footer className="flex flex-col gap-3 border-t p-4">
        {c.behind ? (
          <p className="text-[13px] text-muted-foreground">An earlier week of this store is still waiting. Decide on that one first; this one is then compared again.</p>
        ) : (
          <>
            <SubmitStep step={steps.length + 1} label="Approve check" missing={missing} busy={busy} onSubmit={() => decide(true)} enter={false} />
            <p className="text-[12px] text-pretty text-muted-foreground">
              Approving shows {c.findings.length ? "the approved changes" : "this week"} to everyone who watches {c.brand}.
            </p>
            <div className="flex flex-wrap items-center gap-2 border-t pt-3">
              <Button variant="outline" size="sm" disabled={busy || !said(reason)} onClick={() => decide(false)}>Reject check</Button>
              <p className="text-[12px] text-pretty text-muted-foreground">
                {said(reason) ? "Rejecting shows this week as missed to everyone who watches the store." : "To reject instead, say in step " + soundStep + " why the check is not sound."}
              </p>
            </div>
          </>
        )}
        {error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
      </footer>
    </article>
  );
}

/** The page as it was read. A section the other page does not have, word for word, is marked. */
function Page({ title, sections, other }: { title: string; sections: WatchSeen[]; other: WatchSeen[] | null }) {
  const same = new Set(other?.map((s) => s.text));
  return (
    <div className="min-w-0">
      <p className="mb-2 text-[12px] font-medium text-muted-foreground">{title}</p>
      <ol className="flex flex-col gap-1.5">
        {sections.map((s, i) => {
          const differs = other !== null && !same.has(s.text);
          return (
            <li key={i} className={cn("rounded-lg border px-3 py-2 text-[12px]", differs && "border-primary")}>
              <p className="text-muted-foreground">{s.type === "unknown" ? "section" : s.type}{differs && <span className="font-medium text-link"> · different</span>}</p>
              <p className="break-words">{s.text}</p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function ApprovedRow({ finding: f, questions, onQueue }: { finding: WatchReviewQueue["approved"][number]; questions?: readonly string[]; onQueue: (q: WatchReviewQueue) => void }) {
  const [open, setOpen] = useState<"correct" | "withdraw" | null>(null);
  const [words, setWords] = useState({ fact: f.fact, interpretation: f.interpretation ?? "" });
  // Empty each time, whatever it was: a person gives the question to the words as they are now.
  const [topic, setTopic] = useState<Topic>({ question: "", connection: "" });
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = (next: "correct" | "withdraw") => { setOpen(open === next ? null : next); setReason(""); setTopic({ question: "", connection: "" }); };
  const asks = open === "correct" && Boolean(questions), whyStep = asks ? 3 : 2;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onQueue(await send(`/api/reviews/watch/findings/${f.id}`, open === "withdraw" ? { withdraw: true, reason } : { fact: words.fact, interpretation: words.interpretation || null, ...(topic.question && { topic: topicOf(topic) }), reason }));
      setOpen(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-3 p-4">
      <div className="text-[13px]">
        <p className="text-[12px] text-muted-foreground">{f.brand} · {watchDay(f.afterAt)}{f.corrected && " · Corrected"}</p>
        <p className="mt-0.5 text-pretty">{f.fact}</p>
        {questions && (
          <p className="mt-1 text-[12px] text-pretty text-muted-foreground">
            {f.topic ? <>Speaks to “{f.topic.question}” {f.topic.connection}</> : "No shopper question, so no example or test shows beside it."}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" active={open === "correct"} aria-expanded={open === "correct"} disabled={busy} onClick={() => pick("correct")}>Correct</Button>
        <Button size="sm" variant="outline" active={open === "withdraw"} aria-expanded={open === "withdraw"} disabled={busy} onClick={() => pick("withdraw")}>Withdraw</Button>
      </div>
      {open && (
        <div className="flex flex-col gap-4 rounded-lg border p-3">
          <StepGuide
            label={`${open === "correct" ? "Correct" : "Withdraw"} this change`}
            steps={[
              open === "correct"
                ? { key: "words", title: "Fix the words", state: words.fact.trim() && words.fact.trim() !== f.fact ? "done" : words.fact.trim() ? "optional" : "needed",
                    hint: "Change what customers will read. Both fields can change.", body: <Words {...words} onChange={(over) => setWords((w) => ({ ...w, ...over }))} /> }
                : { key: "words", title: "Fix the words", state: "skipped", hint: "Withdrawing removes the change; there are no words to fix." },
              ...(asks ? [{
                key: "question", title: "Give its shopper question again", state: topic.question ? (topicSaid(topic) ? "done" : "needed") : "optional",
                hint: "A correction takes away the example and the test beside the change. Give the question again if it still fits these words.",
                body: <Question questions={questions!} {...topic} onChange={(over) => setTopic((t) => ({ ...t, ...over }))} />,
              } satisfies GuideStep] : []),
              { key: "why", title: "Say why", state: said(reason) ? "done" : "needed", body: <Reason value={reason} onChange={setReason} common={open === "correct" ? WHY.correct : WHY.dismiss} label="Reason" /> },
            ]}
          />
          <SubmitStep step={whyStep + 1} label={open === "correct" ? "Correct for everyone" : "Withdraw for everyone"} busy={busy} onSubmit={save} enter={false}
            missing={!said(reason) ? `say why in step ${whyStep}.` : open === "correct" && !words.fact.trim() ? "write what was seen in step 1." : asks && !topicSaid(topic) ? "say in step 2 how the change speaks to the question." : null} />
          <p className="text-[12px] text-pretty text-muted-foreground">
            {open === "correct" ? "Every brief and history that shows this change updates, marked as corrected." : "The change disappears from every brief and history that shows it, with a note that it was withdrawn."}
          </p>
        </div>
      )}
      {error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
    </li>
  );
}

function Words({ fact, interpretation, onChange }: { fact: string; interpretation: string; onChange: (over: { fact?: string; interpretation?: string }) => void }) {
  return (
    <div className="grid gap-2 text-[12px]">
      <label className="grid gap-1">What was seen<textarea rows={2} maxLength={2000} value={fact} onChange={(e) => onChange({ fact: e.target.value })} className={FIELD} /></label>
      <label className="grid gap-1">Why it may matter<textarea rows={2} maxLength={2000} value={interpretation} onChange={(e) => onChange({ interpretation: e.target.value })} className={FIELD} /></label>
    </div>
  );
}

/** The shopper question a change speaks to: what an example from another store, and the test beside it, are chosen by. */
function Question({ questions, question, connection, onChange }: Topic & { questions: readonly string[]; onChange: (over: Partial<Topic>) => void }) {
  return (
    <div className="grid gap-2 text-[12px]">
      <label className="grid gap-1">
        <span className="font-medium">Which shopper question does it speak to?</span>
        <select value={question} onChange={(e) => onChange({ question: e.target.value })} className={cn(FIELD, "h-8 py-0 touch:h-11")}>
          <option value="">None of these: no example or test beside it</option>
          {questions.map((q) => <option key={q} value={q}>{q}</option>)}
        </select>
      </label>
      {question && (
        <label className="grid gap-1">
          How the change speaks to it, in one sentence customers will read
          <input value={connection} onChange={(e) => onChange({ connection: e.target.value })} maxLength={CONNECTION_LENGTH.max} placeholder="Beanpost names the choice of roast." className={cn(FIELD, "h-8 touch:h-11")} />
        </label>
      )}
    </div>
  );
}

function Reason({ value, onChange, common, label }: { value: string; onChange: (reason: string) => void; common: string[]; label: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[12px] font-medium">{label}</label>
      <div className="flex flex-wrap gap-1.5">
        {common.map((r) => <Button key={r} size="sm" variant="secondary" active={value === r} aria-pressed={value === r} onClick={() => onChange(r)}>{r}</Button>)}
      </div>
      <input id={id} value={value} onChange={(e) => onChange(e.target.value)} maxLength={1000} placeholder="Pick a reason or write one" className={cn(FIELD, "h-8 touch:h-11")} />
    </div>
  );
}

const OpenPage = ({ url }: { url: string }) => (
  <a href={url} target="_blank" rel="noreferrer noopener" className="inline-flex shrink-0 items-center gap-1 rounded text-[12px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
    Open the page <ExternalLink aria-hidden className="size-3" />
  </a>
);
