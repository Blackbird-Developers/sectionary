import { redirect } from "next/navigation";

/**
 * The home address (Art, 22 Dec 2026): Sites is where Blimp starts. The wall of blocks lived here before and is at
 * /blocks now, so an old link to it (/?open=<block>, /?host=<store>, a shared search, the links the MCP gives) is
 * sent on with everything it carried.
 */
export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, v);
  redirect(query.size ? `/blocks?${query}` : "/sites");
}
