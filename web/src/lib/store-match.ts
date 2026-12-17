/**
 * Stores matching what someone typed, closest name first. Used by the search
 * box (command palette) and the Store filter.
 *
 * Both used to keep only "contains" and order by block count, so a bigger store
 * with a longer name beat the one whose name was typed: "blackbird" listed
 * blackbirdballard.com (11 blocks) above blackbird.marketing (7), and people
 * clicked the wrong one (3 Dec 2026). The order now:
 *   0  the host itself (www. ignored)             blackbird.marketing
 *   1  a part of its name, not the ending         "blackbird" → blackbird.marketing, "duolingo" → store.duolingo.com
 *   2  the host starts with it                    "blackbirdb" → blackbirdballard.com
 *   3  a part of its name starts with it          "duo" → store.duolingo.com
 *   4  anywhere in it
 * Within a rank the list keeps the order it came in (most blocks first).
 */
export function storeMatchRank(host: string, typed: string): number {
  const needle = typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  if (!needle) return 4;
  const h = host.toLowerCase().replace(/^www\./, "");
  if (h === needle) return 0;
  const parts = h.split(".");
  const name = parts.length > 1 ? parts.slice(0, -1) : parts;
  if (name.includes(needle)) return 1;
  if (h.startsWith(needle)) return 2;
  if (name.some((p) => p.startsWith(needle))) return 3;
  if (h.includes(needle)) return 4;
  return -1;
}

/** The stores whose host matches `typed`, closest first; everything, as given, when nothing is typed. */
export function rankStores<T>(stores: readonly T[], typed: string, hostOf: (store: T) => string): T[] {
  if (!typed.trim()) return [...stores];
  return stores
    .map((store, at) => ({ store, at, rank: storeMatchRank(hostOf(store), typed) }))
    .filter((s) => s.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map((s) => s.store);
}
