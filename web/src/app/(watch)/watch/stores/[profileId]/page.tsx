import { notFound } from "next/navigation";
import { watchTitle, watchVisitor } from "@/server/watch-page";
import { database } from "@/server/db";
import { isId } from "@/server/watch";
import { readHistory } from "@/server/watch-history";
import { WatchSignIn } from "@/components/watch-home";
import { WatchHistoryView } from "@/components/watch-history";

export const generateMetadata = () => watchTitle("Store history · Watch");
export const dynamic = "force-dynamic";

/** /watch/stores/[profileId] · one watched store's weeks. A 404 for a store the account doesn't watch, and until WATCH_UI is on. */
export default async function WatchStorePage({ params }: { params: Promise<{ profileId: string }> }) {
  const { profileId } = await params;
  // W06 first, before the history is read: off and not invited are the same 404 as a store the account doesn't watch.
  const { user, access } = await watchVisitor();
  if (access === "off" || access === "not-invited") notFound();
  if (!user) return <WatchSignIn next={isId(profileId) ? `/watch/stores/${profileId}` : "/watch"} />;
  const history = isId(profileId) ? await readHistory(database(), user.id, profileId) : null;
  if (!history) notFound();
  return <WatchHistoryView history={history} />;
}
