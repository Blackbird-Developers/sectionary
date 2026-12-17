import { Fragment } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { day, Empty, NoAnswer, NotConnected, Section, StatusPill, Table, when } from "@/components/model-versions";
import { EVENT_LABEL, FAULT_COLUMNS, faultRows, pct, scoreLine, titleOf } from "@/lib/model-versions";
import { currentUser } from "@/server/auth";
import { LearnedTabs, ReviewFrame } from "@/components/review-frame";
import { aiDatabase, readVersion, type ScoredBeside, type Version, type VersionPage } from "@/server/model-versions";

export const metadata: Metadata = { title: "Blimp's model", robots: { index: false } };
export const dynamic = "force-dynamic";

// Params typed by hand rather than with the generated PageProps helper: CI type-checks before `next build` has generated it.
type Props = { params: Promise<{ name: string; version: string }> };

const VERSION = /^[0-9]+(\.[0-9]+)*$/;
const decoded = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
};

/**
 * /review/model/<name>/<version> · staff only, like /review. One version of Blimp's model (docs/AI.md): what it is, its
 * model card and release notes, its scores on each snapshot beside the live version's on the same items, and its whole
 * history. It only reads (server/model-versions.ts).
 */
export default async function ModelVersionPage({ params }: Props) {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  const p = await params;
  const name = decoded(p.name);
  const version = decoded(p.version);
  if (!name || !version || !VERSION.test(version)) notFound();
  const sql = aiDatabase();
  const page = sql
    ? await readVersion(sql, name, version).catch((error: unknown) => {
        console.error("The model's database:", error);
        return undefined;
      })
    : undefined;
  if (page === null) notFound();
  return (
    <ReviewFrame area="blocks" step="learned">
      <LearnedTabs current="model" />
      <div className="flex max-w-4xl flex-col gap-8 text-[14px] leading-relaxed">
        <header className="flex flex-col gap-2">
          <Link href="/review/model" className="inline-flex w-fit items-center gap-1 rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <ArrowLeft className="size-3.5" aria-hidden /> Blimp&apos;s model
          </Link>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-heading text-[20px] font-extrabold tracking-[-0.03em]">{titleOf({ name, version })}</h2>
            {page ? <StatusPill status={page.version.status} /> : null}
          </div>
          {page ? <Facts v={page.version} /> : null}
        </header>
        {!sql ? <NotConnected /> : !page ? <NoAnswer /> : <VersionBody page={page} />}
      </div>
    </ReviewFrame>
  );
}

function Facts({ v }: { v: Version }) {
  const facts: [string, string][] = [
    ...(v.kind === "rules"
      ? [["What it is", "The capture rules, not a trained model"] as [string, string]]
      : [["Trained from", v.base_model ?? ""], ["Training data", `Snapshot ${v.dataset}`], ["Weights", v.artifact ?? ""]] as [string, string][]),
    ["Registered", `${day(v.created_at)} by ${v.made_by}`],
  ];
  return (
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-[13px]">
      {facts.map(([label, value]) => (
        <Fragment key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-words">{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function VersionBody({ page: { version: v, live, scored, history } }: { page: VersionPage }) {
  return (
    <>
      <Section title="Model card" note="What it is, what it learned from, what it is for and what it is not for.">
        {v.card?.trim() ? <Text>{v.card.trim()}</Text> : <Empty>No card written yet.</Empty>}
      </Section>

      <Section title="Release notes" note="What it fixed and what changed.">
        {v.notes?.trim() ? <Text>{v.notes.trim()}</Text> : <Empty>None.</Empty>}
      </Section>

      <Section title="Scores" note="On each snapshot it was scored on, the newest first: what it said of the snapshot's test items, against what people decided.">
        {scored.length ? scored.map((s) => <SnapshotScores key={s.dataset} s={s} live={live} />) : <Empty>Not scored yet.</Empty>}
      </Section>

      <Section title="History" note="The oldest first. Nothing here is ever deleted.">
        <Table head={["When", "What", "By", "Note"]} rows={history.map((h) => [when(h.at), EVENT_LABEL[h.event] ?? h.event, h.made_by, h.note ?? ""])} />
      </Section>
    </>
  );
}

function SnapshotScores({ s, live }: { s: ScoredBeside; live: Version | null }) {
  const unread = s.scores.unread ? ` It could not read ${s.scores.unread} screenshot${s.scores.unread === 1 ? "" : "s"}.` : "";
  return (
    <article className="flex flex-col gap-2 rounded-xl border p-4">
      <div>
        <h3 className="font-heading text-[16px] font-semibold">Snapshot {s.dataset}</h3>
        <p className="text-[12px] text-muted-foreground">Scored {day(s.updated_at)} by {s.made_by}</p>
      </div>
      <p>It {scoreLine(s.scores)}.{unread}</p>
      {s.live && live ? (
        <p>
          {titleOf(live)}, the live version, on the same items: it agrees with people on {pct(s.live.scores.agreement)}, and its F1 at finding problems is{" "}
          {pct(s.live.scores.problems.f1)} (this version&apos;s: {pct(s.scores.problems.f1)}). This version gets {s.live.fixed} right that {titleOf(live)} got
          wrong, and {s.live.broken} wrong that it got right.
        </p>
      ) : null}
      <Table head={FAULT_COLUMNS} rows={faultRows(s.scores)} numericFrom={1} />
    </article>
  );
}

const Text = ({ children }: { children: string }) => <div className="whitespace-pre-wrap break-words rounded-xl border p-4 text-[13px]">{children}</div>;
