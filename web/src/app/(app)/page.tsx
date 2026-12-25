import { redirect } from "next/navigation";
import { WALL_KEYS } from "@/lib/wall-keys";

/**
 * The home address never renders: next.config.ts redirects it before any page runs (an old link to the wall of
 * blocks to /blocks, everything else to Sites). This is the same rule for a server that somehow skipped it.
 */
export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const given = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(given)) for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, v);
  const wall = WALL_KEYS.some((key) => key in given);
  redirect(`${wall ? "/blocks" : "/sites"}${query.size ? `?${query}` : ""}`);
}
