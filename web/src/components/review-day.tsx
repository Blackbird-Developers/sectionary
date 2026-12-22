"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, CircleSlash, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BEAT_SECONDS, dayApi, IDLE_SECONDS, minutes, type DayHistory, type DaySync, type DayTask, type MyDay, type TeamDay } from "@/lib/review-day";

const SYNC: Record<DaySync, string> = { off: "Not connected", none: "Nothing to send", waiting: "Waiting to send", sent: "Up to date", attention: "Needs attention" };
const left = (d: MyDay) => d.tasks.filter((t) => t.status === "open");
const named = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

/** This person's day, read on arrival and whenever the tab comes back to the front. */
function useMyDay() {
  const [day, setDay] = useState<MyDay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => dayApi.mine().then((d) => { setDay(d); setError(null); }, (e: Error) => setError(e.message)), []);
  useEffect(() => {
    void load();
    const back = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [load]);
  return { day, error, setDay, setError, load };
}

/** The Review home's way in. */
export function MyDayCard() {
  const { day, error } = useMyDay();
  return (
    <Link href="/review/day" className="flex items-center justify-between gap-3 rounded-xl border border-primary bg-primary/8 px-4 py-3.5 outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span>
        <span className="block text-[16px] font-bold tracking-[-0.01em]">My day</span>
        <span className="text-[13px] text-muted-foreground">{error ? "Could not be loaded." : !day ? "Loading…" : day.total === 0 ? "Nothing for you today." : `${day.done} of ${day.total} done · ${minutes(day.seconds)} so far`}</span>
      </span>
      <ArrowRight className="size-4 shrink-0" aria-hidden />
    </Link>
  );
}

export function MyDayScreen() {
  const { day, error, setDay, setError, load } = useMyDay();
  const next = day && left(day)[0];
  const block = (id: string, note: string) => dayApi.act(id, "block", note).then(setDay, (e: Error) => setError(e.message));
  return (
    <div className="flex flex-col gap-4 py-2">
      <header className="flex flex-col gap-1">
        <Link href="/review" className="inline-flex w-fit items-center gap-1 rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <ArrowLeft className="size-3.5" aria-hidden /> Back to Review
        </Link>
        <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">My day</h1>
        {day && <p className="text-[13px] text-muted-foreground">{named(day.date)}</p>}
      </header>
      {error && (
        <p role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 text-[13px] text-destructive">
          {error} <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
        </p>
      )}
      {!day && !error && <div className="shimmer h-48 rounded-xl border bg-muted" aria-busy />}
      {day && (
        <>
          {day.total > 0 && <section aria-label="Progress" className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card px-4 py-3.5">
            <dl className="flex flex-wrap gap-x-8 gap-y-2">
              <Figure name="Done" value={`${day.done} of ${day.total}`} />
              <Figure name="Time reviewing" value={minutes(day.seconds)} />
              <Figure name="Next Level" value={SYNC[day.sync]} />
            </dl>
            {next && (
              <Link href={next.href} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 touch:h-11 text-[13px] font-medium text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                {day.done ? "Next review" : "First review"} <ArrowRight className="size-4" aria-hidden />
              </Link>
            )}
          </section>}
          {day.total === 0 ? (
            <p className="rounded-xl border bg-card p-10 text-center text-[14px] text-muted-foreground">Nothing for you today.</p>
          ) : (
            <ul className="divide-y rounded-xl border bg-card">
              {day.tasks.map((t) => <TaskRow key={t.id} task={t} onBlock={block} />)}
            </ul>
          )}
          {day.seesTeam && <Team stamp={`${day.done}:${day.seconds}`} />}
          <Earlier team={day.seesTeam} />
        </>
      )}
    </div>
  );
}

const Figure = ({ name, value }: { name: string; value: string }) => (
  <div>
    <dt className="text-[12px] text-muted-foreground">{name}</dt>
    <dd className="font-heading text-[18px] font-extrabold tracking-[-0.02em] tabular-nums">{value}</dd>
  </div>
);

function TaskRow({ task: t, onBlock }: { task: DayTask; onBlock: (id: string, note: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const done = t.status === "done";
  return (
    <li className="flex flex-col gap-2 px-4 py-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-3">
        <span className={cn("grid size-5 shrink-0 place-items-center rounded-full border", done && "border-primary bg-primary text-primary-foreground")}>
          {done ? <Check className="size-3" strokeWidth={3} aria-label="Done" /> : t.status === "blocked" ? <CircleSlash className="size-3" aria-label="Blocked" /> : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn("block font-medium", done && "text-muted-foreground")}>{t.label}</span>
          <span className="block truncate text-muted-foreground">
            {t.brand}{t.since && ` · from ${named(t.since)}`}{t.status === "blocked" && t.note && ` · blocked: ${t.note}`}
          </span>
        </span>
        <span className="font-mono text-[12px] tabular-nums text-muted-foreground">{t.seconds || !done ? minutes(t.seconds) : "Not timed"}</span>
        {!done && t.status !== "blocked" && <Button size="sm" variant="ghost" aria-expanded={asking} onClick={() => setAsking(!asking)}>Blocked</Button>}
        {!done && <Link href={t.href} className="inline-flex h-8 items-center rounded-lg border px-3 font-medium touch:h-11 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">Open</Link>}
      </div>
      {asking && !done && (
        <form className="flex flex-wrap gap-2 pl-8" onSubmit={(e) => { e.preventDefault(); onBlock(t.id, note); setAsking(false); }}>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} minLength={3} required aria-label="What is in the way?" placeholder="What is in the way?"
            className="h-8 min-w-0 flex-1 rounded-lg border bg-background px-2.5 touch:h-11 outline-none focus-visible:ring-3 focus-visible:ring-ring/50" />
          <Button size="sm" type="submit">Mark blocked</Button>
        </form>
      )}
    </li>
  );
}

/** Everyone's day, for those who may see it. People in name order: this is for sharing out work, not comparing speed. */
function Team({ stamp }: { stamp: string }) {
  const [team, setTeam] = useState<TeamDay | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    dayApi.team().then((t) => alive && (setTeam(t), setFailed(false)), () => alive && setFailed(true));
    return () => { alive = false; };
  }, [stamp]);
  if (failed) return <p className="text-[13px] text-destructive">The team’s day could not be loaded.</p>;
  if (!team) return null;
  const cell = "px-3 py-2.5 text-right tabular-nums";
  return (
    <section aria-label="The team today" className="flex flex-col gap-2">
      <h2 className="text-[16px] font-bold tracking-[-0.01em]">The team today</h2>
      <p className="text-[13px] text-muted-foreground">
        {team.stores} {team.stores === 1 ? "store" : "different stores"} reviewed: {team.verdicts} {team.verdicts === 1 ? "verdict" : "verdicts"}, {team.firstRatings} first and {team.secondRatings} second {team.secondRatings === 1 ? "rating" : "ratings"}, {team.settled} settled.
        {team.unassigned > 0 && ` ${team.unassigned} ${team.unassigned === 1 ? "review waits" : "reviews wait"} for someone who can take ${team.unassigned === 1 ? "it" : "them"}.`}
      </p>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full min-w-[600px] text-[13px]">
          <thead className="text-[12px] text-muted-foreground">
            <tr className="border-b">
              <th scope="col" className="px-3 py-2 text-left font-medium">Person</th>
              {["Done", "Blocked", "From earlier days", "Time", "Not timed"].map((h) => <th key={h} scope="col" className="px-3 py-2 text-right font-medium">{h}</th>)}
              <th scope="col" className="px-3 py-2 text-left font-medium">Next Level</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {team.people.map((p) => (
              <tr key={p.name}>
                <th scope="row" className="px-3 py-2.5 text-left font-medium">{p.name}</th>
                <td className={cell}>{p.done} of {p.total}</td><td className={cell}>{p.blocked}</td><td className={cell}>{p.carried}</td><td className={cell}>{minutes(p.seconds)}</td><td className={cell}>{p.untimed}</td>
                <td className="px-3 py-2.5">{SYNC[p.sync]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The days before today: what was finished, what was left and the time spent. One's own, or everyone's for those who may see it. */
function Earlier({ team }: { team: boolean }) {
  const [history, setHistory] = useState<DayHistory | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    dayApi.history().then((h) => alive && setHistory(h), () => alive && setFailed(true));
    return () => { alive = false; };
  }, []);
  if (failed) return <p className="text-[13px] text-destructive">Earlier days could not be loaded.</p>;
  if (!history) return null;
  const cell = "px-3 py-2.5 text-right tabular-nums";
  return (
    <section aria-label="Earlier days" className="flex flex-col gap-2">
      <h2 className="text-[16px] font-bold tracking-[-0.01em]">Earlier days</h2>
      {history.days.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">Nothing in the last two weeks.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full min-w-[480px] text-[13px]">
            <thead className="text-[12px] text-muted-foreground">
              <tr className="border-b">
                <th scope="col" className="px-3 py-2 text-left font-medium">Day</th>
                {team && <th scope="col" className="px-3 py-2 text-left font-medium">Person</th>}
                {["Done", "Left unfinished", "Time"].map((h) => <th key={h} scope="col" className="px-3 py-2 text-right font-medium">{h}</th>)}
              </tr>
            </thead>
            {history.days.map((d) => (
              <tbody key={d.date} className="divide-y border-b last:border-b-0">
                {d.people.map((p, i) => (
                  <tr key={p.name}>
                    {i === 0 && <th scope="rowgroup" rowSpan={d.people.length} className="px-3 py-2.5 text-left align-top font-medium">{named(d.date)}</th>}
                    {team && <th scope="row" className="px-3 py-2.5 text-left font-normal">{p.name}</th>}
                    <td className={cell}>{p.done}</td><td className={cell}>{p.unfinished}</td><td className={cell}>{minutes(p.seconds)}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * The timer of one task, in the open store. It starts when the reviewer says so (or by itself, with `auto`), stops when the page goes to the back, when
 * nobody touches it for a while, or when the decision is saved, and every number it shows is the server's plus the seconds since.
 */
export function DayTimer({ id, decided, auto = false }: { id: string; decided: boolean; /** Start it on arrival, with no press (the guided review). A pause is still ended by hand. */ auto?: boolean }) {
  const [day, setDay] = useState<MyDay | null>(null);
  const [since, setSince] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const touched = useRef(0);
  const task = day?.tasks.find((t) => t.id === id) ?? null;
  const running = Boolean(task?.running) && !decided;

  const take = useCallback((d: MyDay) => { setDay(d); setSince(0); }, []);
  const act = useCallback((action: "start" | "beat" | "pause", why: string | null = null) =>
    dayApi.act(id, action).then((d) => { take(d); setNote(why); }, (e: Error) => setNote(e.message)), [id, take]);

  // On arrival, and again once the decision is saved: the list then holds what comes next.
  useEffect(() => {
    let alive = true;
    dayApi.mine().then((d) => {
      if (!alive) return;
      take(d);
      const mine = d.tasks.find((t) => t.id === id);
      if (auto && !decided && mine && mine.status !== "done" && !mine.running) void act("start");
    }, (e: Error) => alive && setNote(e.message));
    return () => { alive = false; };
  }, [decided, take, auto, id, act]);

  useEffect(() => {
    if (!running) return;
    touched.current = Date.now();
    const touch = () => { touched.current = Date.now(); };
    const hidden = () => { if (document.visibilityState === "hidden") void act("pause", "Paused while this tab was in the background."); };
    const tick = window.setInterval(() => setSince((s) => s + 1), 1000);
    const beat = window.setInterval(() => {
      if (Date.now() - touched.current > IDLE_SECONDS * 1000) void act("pause", "Paused after two minutes without activity. Still reading? Carry on.");
      else void act("beat");
    }, BEAT_SECONDS * 1000);
    const moves = ["pointermove", "keydown", "wheel", "touchstart"] as const;
    for (const m of moves) window.addEventListener(m, touch, { passive: true, capture: true });
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(beat);
      for (const m of moves) window.removeEventListener(m, touch, { capture: true });
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [running, act]);
  // Closing the store pauses it. After a decision there is nothing running, and the server ignores this.
  useEffect(() => () => void dayApi.act(id, "pause").catch(() => {}), [id]);

  if (!day) return note ? <p role="alert" className="border-b px-4 py-2 text-[12px] text-destructive">{note}</p> : null;
  if (!task) return <p className="border-b px-4 py-2 text-[12px] text-muted-foreground">This review is no longer on your list. <Link href="/review/day" className="text-link underline-offset-4 hover:underline">My day</Link></p>;
  const open = left(day).filter((t) => t.id !== id);
  const next = open.find((t) => t.host === task.host) ?? open[0];
  const closed = decided || task.status === "done";
  return (
    <div className="flex min-h-12 shrink-0 flex-col justify-center gap-1 border-b bg-primary/8 py-2 pr-14 pl-4">
      <div className="flex items-center gap-2">
        <span className="font-mono text-[13px] tabular-nums" aria-label="Time on this review">{minutes(task.seconds + (running ? since : 0))}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">{closed ? "Saved" : running ? "Timing this review" : task.seconds ? "Paused" : "Not started"}</span>
        {closed ? (
          <Link href={next?.href ?? "/review/day"} className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 touch:h-11 text-[12px] font-medium text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {next ? (next.host === task.host ? "Now rate its design" : "Next review") : "Back to My day"} <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        ) : running ? (
          <Button size="sm" variant="outline" onClick={() => void act("pause")}><Pause /> Pause</Button>
        ) : (
          <Button size="sm" onClick={() => void act("start")}><Play /> {task.seconds ? "Carry on" : "Start"}</Button>
        )}
      </div>
      {note && !closed && <p role="status" className="text-[12px] text-pretty text-muted-foreground">{note}</p>}
    </div>
  );
}
