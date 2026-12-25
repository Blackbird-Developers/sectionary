import { notFound } from "next/navigation";
import { watchTitle, watchVisitor } from "@/server/watch-page";
import { database } from "@/server/db";
import { listWatched, watchRequestsOn } from "@/server/watch";
import { listIssues } from "@/server/watch-issues";
import { openRequests } from "@/server/watch-requests";
import { WatchHome, WatchSignIn } from "@/components/watch-home";

export const generateMetadata = () => watchTitle("Watch");
export const dynamic = "force-dynamic";

/** /watch · the stores the account watches and its weekly issues. A 404 until WATCH_UI is on, and for an account outside the pilot. */
export default async function WatchPage() {
  const { user, access } = await watchVisitor();
  if (access === "off" || access === "not-invited") notFound();
  if (!user) return <WatchSignIn next="/watch" />;
  const [list, issues, asked] = await Promise.all([listWatched(user), listIssues(database(), user.id), watchRequestsOn() ? openRequests(database(), user.id) : []]);
  return <WatchHome first={list} issues={issues} asked={asked} />;
}
