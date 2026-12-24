"use client";

// Staff's queue of stores customers asked Watch for (/review/watch/requests, BLIMP-80, on Buna's routes from BLIMP-79):
//   GET  /api/reviews/watch/requests        WatchRequestQueue, one row a storefront however many accounts asked
//   POST /api/reviews/watch/requests/[id]   { decline, customerReason, note? } or { retry }, answers WatchRequestQueue
// Staff only. It shows how many accounts wait, never who, and nothing here reaches a customer except the reason written
// for them with a final decline. Checks themselves are reviewed once each on /review/watch, like any other.

import { useEffect, useId, useRef, useState } from "react";
import type { WatchRequestDecision, WatchRequestQueue, WatchRequestQueueItem } from "@/contracts/api";
import { Button } from "@/components/ui/button";
import { viewLabel, watchDay } from "@/lib/watch";
import { cn } from "@/lib/utils";

const FIELD = "w-full rounded-lg border bg-background px-2.5 py-1.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 touch:text-[16px]";
const STATE: Record<WatchRequestQueueItem["state"], string> = {
  waiting: "Waiting for a place",
  admitted: "Checked weekly, not published yet",
  published: "Published",
  declined: "Declined",
};

async function send(id: string, body: WatchRequestDecision): Promise<WatchRequestQueue> {
  const res = await fetch(`/api/reviews/watch/requests/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const answer = (await res.json().catch(() => null)) as (WatchRequestQueue & { error?: string }) | null;
  if (res.status === 404) throw new Error("Not saved: this browser is no longer signed in as staff. Sign in as staff again, then reload this page.");
  if (!res.ok || !answer) throw new Error(`${answer?.error ?? "That was not saved. Try again in a moment."}${res.status === 409 ? " Reload the page to see how it stands." : ""}`);
  return answer;
}

export function WatchRequestQueueView({ first }: { first: WatchRequestQueue }) {
  const [queue, setQueue] = useState(first);
  const open = queue.items.filter((i) => i.state !== "declined" && i.state !== "published");
  const closed = queue.items.filter((i) => i.state === "declined" || i.state === "published");
  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="asked" className="flex flex-col gap-3">
        <h2 id="asked" className="font-heading text-[15px] font-semibold">Asked for <span className="font-normal text-muted-foreground tabular-nums" role="status">{open.length}</span></h2>
        {open.length === 0 ? (
          <p className="rounded-lg border border-dashed p-8 text-center text-[13px] text-muted-foreground">No store waits.</p>
        ) : (
          <ul className="flex flex-col gap-3">{open.map((i) => <Item key={`${i.id} ${i.state}`} item={i} onQueue={setQueue} />)}</ul>
        )}
      </section>
      <section aria-labelledby="decided" className="flex flex-col gap-3">
        <h2 id="decided" className="font-heading text-[15px] font-semibold">Published or declined</h2>
        {closed.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">None yet.</p>
        ) : (
          <ul className="flex flex-col gap-3">{closed.map((i) => <Item key={`${i.id} ${i.state}`} item={i} onQueue={setQueue} />)}</ul>
        )}
      </section>
    </div>
  );
}

function Item({ item, onQueue }: { item: WatchRequestQueueItem; onQueue: (q: WatchRequestQueue) => void }) {
  const id = useId();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The keyboard follows the form: into the reason when it opens, back to "Decline…" when it is cancelled.
  const reasonBox = useRef<HTMLTextAreaElement>(null);
  const declineButton = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (declining) reasonBox.current?.focus();
    else if (opened.current) declineButton.current?.focus();
    opened.current = declining;
  }, [declining]);
  const ok = reason.trim().length >= 3 && reason.trim().length <= 500;
  const run = async (body: WatchRequestDecision) => {
    setBusy(true);
    setError(null);
    try {
      onQueue(await send(item.id, body));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-[13px]" aria-labelledby={`${id}-host`}>
      <div className="flex flex-wrap items-center gap-2">
        <p id={`${id}-host`} className="font-semibold">{item.host}</p>
        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", item.state === "declined" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>{STATE[item.state]}</span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px] text-muted-foreground">
        <dt>Page</dt><dd>{viewLabel(item.view)}</dd>
        <dt>First asked</dt><dd>{watchDay(item.firstAsked)}</dd>
        <dt>Accounts waiting</dt><dd className="tabular-nums">{item.waiting}</dd>
        <dt>Approved checks</dt><dd className="tabular-nums">{item.approved} of 2</dd>
        {item.lastCheck && <><dt>Newest check</dt><dd>{`Week of ${watchDay(item.lastCheck.week)} · ${item.lastCheck.state}${item.lastCheck.problem ? ` · ${item.lastCheck.problem}` : ""}`}</dd></>}
        {item.hold && <><dt>Held</dt><dd>{item.hold}</dd></>}
        {item.declined && <><dt>Told the customers</dt><dd className="text-foreground">{item.declined.reason}</dd></>}
        {item.declined?.note && <><dt>Staff note</dt><dd>{item.declined.note}</dd></>}
      </dl>
      {item.state === "declined" ? (
        <div className="flex flex-col items-start gap-1.5">
          {/* Asking again after a final decline is a new request, but the store stays declined until staff reopen it. */}
          {item.waiting > 0 && <p className="text-[12px] font-medium">Asked for again since the decline. Reopen it to check it, or leave it declined.</p>}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run({ retry: true })}>Reopen</Button>
        </div>
      ) : item.state !== "published" && (
        declining ? (
          <form className="mt-1 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (ok) void run({ decline: true, customerReason: reason.trim(), note: note.trim() || undefined }); }}>
            <label className="grid gap-1 text-[12px] font-medium">
              Reason for the customer (they read this)
              <textarea ref={reasonBox} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className={FIELD} aria-describedby={`${id}-reason-help`} />
            </label>
            <p id={`${id}-reason-help`} className="text-[11px] text-muted-foreground">3 to 500 characters. Every account that asked sees it, with a way to ask again.</p>
            <label className="grid gap-1 text-[12px] font-medium">
              Note for staff (never shown to customers)
              <textarea rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} className={FIELD} />
            </label>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" type="submit" disabled={busy} aria-disabled={!ok || undefined} className={cn(!ok && "opacity-60")}>Decline for good</Button>
              <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => setDeclining(false)}>Cancel</Button>
            </div>
          </form>
        ) : (
          <div><Button ref={declineButton} size="sm" variant="outline" onClick={() => setDeclining(true)}>Decline…</Button></div>
        )
      )}
      {error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
    </li>
  );
}
