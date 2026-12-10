"use client";

import { useActionState, useState } from "react";
import { deleteByStaff, exportAccount, lookupAccount, type LookupState } from "@/app/(app)/review/accounts/actions";
import { Button } from "@/components/ui/button";
import { field } from "@/components/sign-in-form";
import { cn } from "@/lib/utils";

const idle: LookupState = { status: "idle" };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Find an account by address, export what it holds, or delete it (review/accounts/actions.ts). */
export function StaffAccounts() {
  const [found, lookup, looking] = useActionState(lookupAccount, idle);
  return (
    <div className="flex flex-col gap-4">
      <form action={lookup} className="flex flex-col gap-2 min-[420px]:flex-row">
        <label htmlFor="staff-account-email" className="sr-only">Email address</label>
        <input id="staff-account-email" name="email" type="email" autoComplete="off" placeholder="name@example.com" required
          defaultValue={found.status === "idle" ? "" : (found.email ?? "")} className={cn(field, "min-[420px]:flex-1")} />
        <Button type="submit" size="lg" disabled={looking} className="h-11">{looking ? "Looking…" : "Find account"}</Button>
      </form>
      {found.status === "error" && <p role="alert" className="text-[13px] text-destructive">{found.message}</p>}
      {found.status === "none" && (
        <p className="rounded-xl border bg-card p-4 text-[13px] text-muted-foreground">
          No account uses {found.email}.
          {found.deletions.length > 0 && ` An account with this address was deleted ${found.deletions.map((d) => `on ${day(d.at)} (${d.by === "self" ? "by its owner" : "by staff"})`).join(", ")}.`}
        </p>
      )}
      {found.status === "found" && <Account key={found.userId} {...found} />}
    </div>
  );
}

function Account({ email, userId, summary, paidPlan, staff }: Extract<LookupState, { status: "found" }>) {
  const [result, remove, removing] = useActionState(deleteByStaff, idle);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  if (result.status === "deleted") {
    return <p role="status" className="rounded-xl border bg-card p-4 text-[13px]">The account for {result.email} is deleted. The deletion is logged without the address.</p>;
  }

  async function download() {
    setExporting(true);
    setExportError(null);
    const out = await exportAccount(userId).catch(() => ({ ok: false as const, message: "The export failed. Try again in a minute." }));
    setExporting(false);
    if (!out.ok) return setExportError(out.message);
    const url = URL.createObjectURL(new Blob([out.json], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `blimp-account-${userId}.json` });
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section aria-label={`Account ${email}`} className="flex flex-col gap-4 rounded-xl border bg-card p-4">
      <div>
        <p className="font-heading text-[15px] font-semibold">{email}</p>
        {staff && <p className="text-[13px] text-muted-foreground">Staff. Their reviews stay, under &ldquo;former staff&rdquo;.</p>}
      </div>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[13px]">
        {summary.map((s) => (
          <div key={s.label} className="contents">
            <dt className="text-muted-foreground">{s.label}</dt>
            <dd className="text-right font-mono tabular-nums">{s.count}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-col gap-1">
        <Button variant="outline" className="self-start" onClick={download} disabled={exporting}>{exporting ? "Preparing…" : "Download their data (JSON)"}</Button>
        {exportError && <p role="alert" className="text-[13px] text-destructive">{exportError}</p>}
      </div>
      {paidPlan ? (
        <p className="text-[13px] text-muted-foreground">Their plan is still running. Cancel the subscription in Paddle first, then delete here.</p>
      ) : (
        <form action={remove} className="flex flex-col gap-2 border-t pt-4">
          <input type="hidden" name="user_id" value={userId} />
          <input type="hidden" name="email" value={email} />
          <label className="flex flex-col gap-1 text-[13px]">
            <span>To delete this account and everything above, type the address again</span>
            <input name="confirm" autoComplete="off" className={field} />
          </label>
          <Button type="submit" disabled={removing} className="self-start bg-destructive text-white hover:bg-destructive/85">
            {removing ? "Deleting…" : "Delete account"}
          </Button>
          {result.status === "error" && <p role="alert" className="text-[13px] text-destructive">{result.message}</p>}
        </form>
      )}
    </section>
  );
}
