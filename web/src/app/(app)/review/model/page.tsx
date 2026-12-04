import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { day, Empty, NoAnswer, NotConnected, Section, StatusPill, Table, VersionLink, when } from "@/components/model-versions";
import { EVENT_LABEL, pct, titleOf } from "@/lib/model-versions";
import { currentUser } from "@/server/auth";
import { aiDatabase, readOverviews, type Overview, type Version } from "@/server/model-versions";

export const metadata: Metadata = { title: "Blimp's model", robots: { index: false } };
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ snapshot?: string | string[] }> };

/** How many other snapshots the scores can be switched to. */
const OTHER_SNAPSHOTS = 12;

/**
 * /review/model · staff only, like /review. Blimp's own model, version by version (docs/AI.md): where each version
 * stands, how often it agrees with what people decided, and what happened to it. npm run ai trains, scores and moves the
 * versions; this page only reads them, from the model's own database in AWS (server/model-versions.ts).
 * ?snapshot=<id> shows the scores on that snapshot rather than the newest.
 */
export default async function ModelPage({ searchParams }: Props) {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  const { snapshot } = await searchParams;
  const sql = aiDatabase();
  const models = sql
    ? await readOverviews(sql, typeof snapshot === "string" ? snapshot : null).catch((error: unknown) => {
        console.error("The model's database:", error);
        return null;
      })
    : null;
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-8 py-4 text-[14px] leading-relaxed">
      <header className="flex flex-col gap-2">
        <Link href="/review" className="inline-flex w-fit items-center gap-1 rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <ArrowLeft className="size-3.5" aria-hidden /> Review blocks
        </Link>
        <h1 className="font-heading text-[24px] font-extrabold tracking-[-0.03em]">Blimp&apos;s model</h1>
        <p className="text-muted-foreground">
          Blimp&apos;s own model, version by version: where each version stands, how often it agrees with what people decided, and what happened to it.
          It learns only from the team&apos;s decisions. A new version goes into shadow only when it beats the live one on the same test items, and live
          after a week there. npm run ai trains, scores and moves the versions; this page only reads them.
        </p>
      </header>
      {!sql ? <NotConnected />
        : !models ? <NoAnswer />
        : !models.length ? <Empty>No versions yet: npm run ai -- migrate records version 0, the capture rules.</Empty>
        : models.map((m) => <ModelBody key={m.name} model={m} named={models.length > 1} />)}
    </div>
  );
}

function ModelBody({ model: m, named }: { model: Overview; named: boolean }) {
  // Only when there is more than one model (--name) does each section say which.
  const of = (title: string) => (named ? `${titleOf({ name: m.name, version: "" }).trim()}: ${title.charAt(0).toLowerCase()}${title.slice(1)}` : title);
  const others = m.snapshots.filter((s) => s.dataset !== m.snapshot);
  return (
    <>
      <Section title={of("Versions")} note={m.live ? `Live now: ${titleOf(m.live)}.` : "No version is live."}>
        <Table
          head={["Version", "Status", "What it is", "Registered"]}
          rows={m.versions.map((v) => [<VersionLink key="v" v={v} />, <StatusPill key="s" status={v.status} />, whatItIs(v), `${day(v.created_at)} by ${v.made_by}`])}
        />
      </Section>

      <Section
        title={of(m.snapshot ? `Scores on snapshot ${m.snapshot}` : "Scores")}
        note="How often each version agrees with people on the snapshot's test items, and how well it finds problems. Versions are compared on one snapshot: the same items."
      >
        {m.snapshot ? (
          <>
            <Table
              head={["Version", "Items", "Agrees with people", "Finds problems (recall)", "Right when it says so (precision)", "Problems F1"]}
              numericFrom={1}
              rows={m.scored.map((s) => [
                <VersionLink key="v" v={s.version} />, String(s.scores.items), pct(s.scores.agreement), pct(s.scores.problems.recall), pct(s.scores.problems.precision), pct(s.scores.problems.f1),
              ])}
            />
            {m.unscored.length ? <p className="text-[13px] text-muted-foreground">Not scored on this snapshot: {m.unscored.map((v) => titleOf(v)).join(", ")}.</p> : null}
            {others.length ? (
              <p className="text-[13px] text-muted-foreground">
                Other snapshots:{" "}
                {others.slice(0, OTHER_SNAPSHOTS).map((s, i) => (
                  <span key={s.dataset}>
                    {i ? " · " : null}
                    <Link href={`/review/model?snapshot=${encodeURIComponent(s.dataset)}`} className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                      {s.dataset}
                    </Link>{" "}
                    ({s.versions} version{s.versions === 1 ? "" : "s"})
                  </span>
                ))}
                {others.length > OTHER_SNAPSHOTS ? `, and ${others.length - OTHER_SNAPSHOTS} older` : null}.
              </p>
            ) : null}
          </>
        ) : (
          <Empty>Not scored yet: npm run ai -- rules scores version 0 on a snapshot, and each version after it is scored on the same items.</Empty>
        )}
      </Section>

      <Section title={of("Lately")} note="The newest first. A version's page has all of its history.">
        {m.recent.length ? (
          <Table
            head={["When", "Version", "What", "By", "Note"]}
            rows={m.recent.map((h) => [when(h.at), <VersionLink key="v" v={{ name: m.name, version: h.version }} />, EVENT_LABEL[h.event] ?? h.event, h.made_by, h.note ?? ""])}
          />
        ) : <Empty>Nothing yet.</Empty>}
      </Section>
    </>
  );
}

const whatItIs = (v: Version) => (v.kind === "rules" ? "The capture rules, not a trained model" : `Trained from ${v.base_model} on snapshot ${v.dataset}`);
