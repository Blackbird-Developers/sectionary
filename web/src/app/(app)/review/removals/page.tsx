import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check, Clock, TriangleAlert } from "lucide-react";
import { currentUser } from "@/server/auth";
import { removalQueue, type QueueRequest } from "@/server/removal-queue";
import { robotsLine } from "@/lib/removal";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { addByHand, block, lift, reject, remove, robots, verify } from "./actions";

export const metadata: Metadata = { title: "Store removals · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

const H2 = "font-heading text-[17px] font-semibold";
const FIELD = "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none transition-colors duration-150 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 touch:h-11 dark:bg-input/30";
const CHIP = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[12px]";
const MUTED = "text-[13px] text-muted-foreground text-pretty";

/**
 * /review/removals · staff only. Store removal requests (docs/STORE-REMOVAL.md, RM-07): every store here is already
 * hidden and blocked. Verify a request, remove the store, or close it and show the store again. The clock says how
 * near the 48-hour promise the oldest request is.
 */
export default async function RemovalsPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  const [{ ok, err }, q] = await Promise.all([searchParams, removalQueue()]);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 py-2 sm:py-6">
      <Link href="/review" className="inline-flex items-center gap-1 self-start rounded text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ArrowLeft aria-hidden className="size-3.5" /> Review
      </Link>
      <div>
        <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Store removals</h1>
        <p className={cn(MUTED, "mt-1 text-[14px]")}>
          Every store with an open request is already hidden and blocked. Verify the request, then remove the store. When in doubt,
          remove: a wrongly removed store costs one listing, a wrongly kept one a complaint.
        </p>
      </div>

      {(ok || err) && (
        <p role="status" className={cn("rounded-lg border px-3 py-2 text-[14px] text-pretty", err ? "border-destructive/40 text-destructive" : "bg-card")}>
          {err ?? ok}
        </p>
      )}

      <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border px-4 py-3", q.clock.late ? "border-destructive/40" : "bg-card")}>
        {q.clock.late ? <TriangleAlert aria-hidden className="size-4 text-destructive" /> : <Clock aria-hidden className="size-4 text-muted-foreground" />}
        <span className="text-[14px] font-medium">{q.clock.open} open</span>
        <span className={cn("text-[14px]", q.clock.late ? "font-medium text-destructive" : "text-muted-foreground")}>
          {q.clock.oldestHours === null ? "Nothing waiting" : `oldest ${q.clock.oldestHours} h`}
        </span>
        <span className={MUTED}>
          We promise {q.clock.promiseHours} hours; the warning goes out at {q.clock.warnHours}. Unverified requests close after {q.clock.closeDays} days.
        </span>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className={H2}>Open requests</h2>
        {q.open.length === 0 ? <p className={MUTED}>None.</p> : q.open.map((r) => <OpenRequest key={r.id} r={r} />)}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className={H2}>A request that came by email</h2>
        <form action={addByHand} className="grid gap-2 rounded-xl border bg-card p-4 sm:grid-cols-2">
          <input name="host" required placeholder="yourstore.com" aria-label="Store address" autoCapitalize="none" spellCheck={false} className={FIELD} />
          <input name="email" type="email" required placeholder="Who wrote" aria-label="Their email" className={FIELD} />
          <input name="reason" placeholder="What they said (optional)" aria-label="What they said" className={cn(FIELD, "sm:col-span-2")} />
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" name="scope" value="ab" className="accent-primary" /> A/B tests only
          </label>
          <Button type="submit" className="justify-self-start sm:justify-self-end">Add and hide</Button>
        </form>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className={H2}>Blocked by hand</h2>
        <p className={MUTED}>Hosts blocked without a request, or from config/blocklist.txt. Requests block their own hosts and are not listed here.</p>
        <form action={block} className="flex flex-col gap-2 sm:flex-row">
          <input name="host" required placeholder="store.com" aria-label="Host to block" autoCapitalize="none" spellCheck={false} className={FIELD} />
          <input name="note" placeholder="Why" aria-label="Why" className={FIELD} />
          <Button type="submit" variant="outline">Block</Button>
        </form>
        {q.blocks.length > 0 && (
          <ul className="divide-y rounded-xl border">
            {q.blocks.map((b) => (
              <li key={b.host} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="text-[14px] font-medium">{b.host}</span>
                <span className={CHIP}>{b.source}</span>
                {b.note && <span className={cn(MUTED, "min-w-0 flex-1 truncate")}>{b.note}</span>}
                <form action={lift} className="ml-auto">
                  <input type="hidden" name="host" value={b.host} />
                  <Button type="submit" variant="ghost" size="sm">Lift</Button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className={H2}>Removals</h2>
        {q.removals.length === 0 ? <p className={MUTED}>None yet.</p> : (
          <ul className="divide-y rounded-xl border">
            {q.removals.map((m) => {
              const rows = Object.values(m.rows).reduce((a, b) => a + Number(b), 0);
              return (
                <li key={m.id} className="flex flex-col gap-0.5 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-medium">{m.host}</span>
                    <span className={cn(CHIP, m.outcome === "failed" && "border-destructive/40 text-destructive")}>{m.outcome}</span>
                    <span className={MUTED}>{when(m.startedAt)} · {m.byKind}</span>
                  </div>
                  <p className={MUTED}>
                    {m.objectsDeleted} of {m.objectsFound} file(s) deleted{m.objectsKept ? `, ${m.objectsKept} shared kept` : ""}
                    {m.objectErrors ? `, ${m.objectErrors} failed` : ""} · {rows} row(s) · CDN {m.cdn ?? "not asked"}
                  </p>
                  {m.note && <p className="text-[13px] text-destructive">{m.note}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className={H2}>Recently closed</h2>
        {q.closed.length === 0 ? <p className={MUTED}>None yet.</p> : (
          <ul className="divide-y rounded-xl border">
            {q.closed.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="text-[14px] font-medium">{r.host}</span>
                <span className={CHIP}>{r.status}</span>
                <span className={MUTED}>{r.scope === "ab" ? "A/B tests only · " : ""}{when(r.createdAt)}</span>
                {r.staffNote && <span className={cn(MUTED, "w-full")}>{r.staffNote}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function OpenRequest({ r }: { r: QueueRequest }) {
  const late = r.ageHours >= 24;
  return (
    <article className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <a href={`https://${r.host}`} target="_blank" rel="noreferrer noopener" className="text-[15px] font-semibold underline-offset-4 hover:underline">{r.host}</a>
        <span className={cn(CHIP, r.status === "verified" && "border-primary/40 text-link")}>{r.status === "verified" ? `verified (${r.verifiedVia})` : "not verified"}</span>
        {r.scope === "ab" && <span className={CHIP}>A/B tests only</span>}
        <span className={cn("ml-auto text-[13px]", late ? "font-medium text-destructive" : "text-muted-foreground")}>{r.ageHours} h · {r.source}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="break-all">{r.email}</span>
        <span className={CHIP}>{r.emailConfirmed ? <><Check aria-hidden className="size-3" /> address confirmed</> : "address not confirmed"}</span>
        <span className={CHIP}>{r.emailMatches ? "at the store's domain" : "another domain"}</span>
      </div>
      {r.reason && <p className="text-[14px] text-pretty whitespace-pre-line">&ldquo;{r.reason}&rdquo;</p>}
      {r.staffNote && <p className={cn(MUTED, "whitespace-pre-line")}>Note: {r.staffNote}</p>}
      <p className={MUTED}>
        Holds {r.held.sites} store row(s) and {r.held.blocks} block(s).
        {r.verifyToken && <> Robots.txt line: <code className="rounded bg-muted px-1 font-mono text-[12px]">{robotsLine(r.verifyToken)}</code></>}
      </p>

      <div className="flex flex-col gap-2 border-t pt-3">
        {r.status === "pending" && (
          <div className="flex flex-wrap gap-2">
            {r.verifyToken && (
              <form action={robots}>
                <input type="hidden" name="id" value={r.id} />
                <Button type="submit" variant="outline" size="sm">Check robots.txt</Button>
              </form>
            )}
            <form action={verify} className="flex flex-1 gap-2">
              <input type="hidden" name="id" value={r.id} />
              <input name="note" placeholder="Why it's genuine" aria-label="Why it's genuine" className={cn(FIELD, "h-7")} />
              <Button type="submit" variant="outline" size="sm">Verify</Button>
            </form>
          </div>
        )}
        {r.scope === "store" && (
          <form action={remove} className="flex flex-wrap gap-2">
            <input type="hidden" name="host" value={r.host} />
            <input name="confirm" required placeholder={`Type ${r.host} to remove`} aria-label={`Type ${r.host} to confirm`} autoCapitalize="none" spellCheck={false} className={cn(FIELD, "h-7 flex-1")} />
            <Button type="submit" size="sm">Remove the store</Button>
          </form>
        )}
        <form action={reject} className="flex flex-wrap gap-2">
          <input type="hidden" name="id" value={r.id} />
          <input name="note" placeholder="Why it's closed" aria-label="Why it's closed" className={cn(FIELD, "h-7 flex-1")} />
          <Button type="submit" variant="ghost" size="sm">Close, show the store again</Button>
        </form>
      </div>
    </article>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
