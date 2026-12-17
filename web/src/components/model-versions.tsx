import Link from "next/link";
import { STATUS_LABEL, titleOf, type Status } from "@/lib/model-versions";
import { cn } from "@/lib/utils";

// The pieces of the staff pages of Blimp's model versions (/review/model and a version's page), laid out like
// /review/lessons. Server components: nothing here runs in the browser.

/** A version's page. */
export const versionHref = (v: { name: string; version: string }) => `/review/model/${encodeURIComponent(v.name)}/${encodeURIComponent(v.version)}`;

/** A day, and a moment to the minute, in UTC. */
export const day = (at: Date) => at.toISOString().slice(0, 10);
export const when = (at: Date) => at.toISOString().slice(0, 16).replace("T", " ");

export function VersionLink({ v }: { v: { name: string; version: string } }) {
  return (
    <Link href={versionHref(v)} className="whitespace-nowrap rounded-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
      {titleOf(v)}
    </Link>
  );
}

export function StatusPill({ status }: { status: Status }) {
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium",
        status === "live" ? "bg-primary text-primary-foreground" : status === "shadow" || status === "candidate" ? "border text-foreground" : "bg-muted text-muted-foreground",
      )}
    >
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

/** What the pages say when they cannot read the model's database. */
export function NotConnected() {
  return <Empty>The app is not connected to the model&apos;s database: it needs AI_DATABASE_URL, the blimp_ai_reader login (docs/AI.md).</Empty>;
}
export function NoAnswer() {
  return <Empty>The model&apos;s database did not answer. The server&apos;s log says why.</Empty>;
}

export function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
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

export const Empty = ({ children }: { children: React.ReactNode }) => <p className="text-muted-foreground">{children}</p>;

/** A table; the columns from numericFrom on hold numbers, set to the right. */
export function Table({ head, rows, numericFrom }: { head: readonly string[]; rows: React.ReactNode[][]; numericFrom?: number }) {
  const numeric = (j: number) => numericFrom !== undefined && j >= numericFrom && "text-right tabular-nums";
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full text-left text-[13px]">
        <thead className="bg-muted/50 text-muted-foreground">
          <tr>{head.map((h, j) => <th key={h} className={cn("px-3 py-2 font-medium", numeric(j))}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t align-top">{r.map((c, j) => <td key={j} className={cn("px-3 py-2", numeric(j))}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
