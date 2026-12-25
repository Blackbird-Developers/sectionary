import { notFound } from "next/navigation";
import { watchTitle, watchVisitor } from "@/server/watch-page";
import { database } from "@/server/db";
import { isId } from "@/server/watch";
import { readIssue } from "@/server/watch-issues";
import { WatchSignIn } from "@/components/watch-home";
import { WatchIssueView } from "@/components/watch-issue";
import { sampleIdeas, watchSamplesOn } from "@/lib/watch-samples";

export const generateMetadata = () => watchTitle("Weekly issue · Watch");
export const dynamic = "force-dynamic";

/** /watch/[id] · one weekly issue, for the account it was made for. A 404 for anyone else, as for one that does not exist. */
export default async function WatchIssuePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, access } = await watchVisitor();
  if (access === "off" || access === "not-invited") notFound();
  if (!user) return <WatchSignIn next={isId(id) ? `/watch/${id}` : "/watch"} />;
  const issue = isId(id) ? await readIssue(database(), user.id, id) : null;
  if (!issue) notFound();
  // Made-up examples and tests beside each change, only with WATCH_SAMPLES on this computer (W04). W19 serves real ones.
  const ideas = watchSamplesOn() ? sampleIdeas(issue.items.flatMap((i) => i.findings)) : {};
  return <WatchIssueView issue={issue} ideas={ideas} />;
}
