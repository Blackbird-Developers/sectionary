// The MCP server's A/B tests (A/B test tracking brief, step 5): the library's tests as blimp_list_ab_tests gives
// them, in the server's own snake_case, with versions named by letter as the app names them. The tests come from
// findLibraryTests (server/ab-tests.ts) with the display rules applied (the view ab_tests_shown), so a price,
// shipping or offer test, a testing tool's ids or its configuration never reach here; the mapping below names
// every field it passes on, and drops any test of another type, as a guard. No runtime imports from "@/", so
// node --test loads it (src/server/mcp-ab-tests.test.ts).

import type { AbChangeShown, LibraryTestShown } from "@/contracts/api";
import { clip } from "./shape.ts";

/** The only kinds of test an agent is told about. */
const SHOWN_TYPES: ReadonlySet<string> = new Set(["content", "redirect", "theme"]);
/** Characters of one text a version swaps. */
export const MAX_CHANGE_TEXT = 300;

/** What `outcome` is, said once per answer. */
export const OUTCOME_NOTE =
  "outcome: for an ended test, the version on the page in our first capture of its pages after it ended, read from the text it shows. " +
  "An observation of what the store kept, not a result: Blimp cannot see results, so it never says a version won.";

export type McpAbChange = { kind: "text"; from: string[]; to: string[] } | { kind: "note"; text: string };

export type McpAbTest = {
  id: string;
  store: string;
  brand: string;
  industry: string | null;
  tool: string;
  type: "content" | "redirect" | "theme";
  status: "live" | "ended";
  title: string;
  pages: string[];
  audience: { countries: string[]; excluded_countries: string[]; devices: string[]; other_rules: number };
  first_live_at: string;
  last_seen_at: string;
  ended_at: string | null;
  days: number;
  versions: {
    letter: string; name: string; control: boolean; share: number | null; changes: McpAbChange[]; picture_url: string | null;
    /** What the version does, in plain words, for code and style changes (AbVariationShown.described); null when not described. */
    described: { summary: string; items: { part: string; change: string; colors: string[] }[] } | null;
  }[];
  block: { id: string; page_url: string; page_type: string; viewport: "desktop" | "mobile"; captured_at: string; shows_version: string | null; blimp_url: string } | null;
  outcome: { kind: "shipped" | "kept"; version: string | null; version_name: string | null; block_id: string; page_url: string; seen_at: string } | null;
  blimp_url: string;
};

const letterOf = (i: number) => String.fromCharCode(65 + (i % 26));
const texts = (list: string[]) => list.flatMap((s) => clip(s, MAX_CHANGE_TEXT) ?? []);
const change = (c: AbChangeShown): McpAbChange => (c.kind === "text" ? { kind: "text", from: texts(c.from), to: texts(c.to) } : { kind: "note", text: c.text });

/** One test as an agent gets it. `asset` makes a picture's address (lib/data-source, assetUrl). */
export function mcpAbTest(t: LibraryTestShown, origin: string, asset: (src: string) => string): McpAbTest {
  const o = t.outcome;
  const kept = o && o.variation !== null ? t.variations[o.variation] : undefined;
  return {
    id: t.id,
    store: t.store.host,
    brand: t.store.brand,
    industry: t.store.industry,
    tool: t.tool,
    type: t.type,
    status: t.status,
    title: t.title,
    pages: t.pages,
    audience: { countries: t.audience.countries, excluded_countries: t.audience.excludedCountries, devices: t.audience.devices, other_rules: t.audience.otherRules },
    first_live_at: t.firstLiveAt,
    last_seen_at: t.lastSeenAt,
    ended_at: t.endedAt,
    days: t.days,
    versions: t.variations.map((v, i) => ({
      letter: letterOf(i),
      name: v.name,
      control: v.control,
      share: v.share,
      changes: v.changes.map(change),
      picture_url: v.picture ? asset(v.picture.src) : null,
      described: v.described
        ? { summary: v.described.summary, items: v.described.items.map((d) => ({ part: d.part, change: d.change, colors: [...d.colors] })) }
        : null,
    })),
    block: t.block && {
      id: t.block.blockId,
      page_url: t.block.pageUrl,
      page_type: t.block.pageType,
      viewport: t.block.viewport,
      captured_at: t.block.capturedAt,
      shows_version: t.captured !== null && t.variations[t.captured] ? letterOf(t.captured) : null,
      blimp_url: `${origin}/?open=${encodeURIComponent(t.block.blockId)}`,
    },
    // A shipped version it cannot name is left out, as the app leaves it out.
    outcome: o && (o.kind === "kept" || kept)
      ? {
          kind: o.kind,
          version: kept ? letterOf(o.variation!) : null,
          version_name: kept?.name ?? null,
          block_id: o.block.blockId,
          page_url: o.block.pageUrl,
          seen_at: o.block.capturedAt,
        }
      : null,
    blimp_url: `${origin}/sites/${encodeURIComponent(t.store.host)}?tab=tests`,
  };
}

/** The tests an agent may be told about, mapped. */
export function mcpAbTests(tests: LibraryTestShown[], origin: string, asset: (src: string) => string): McpAbTest[] {
  return tests.filter((t) => SHOWN_TYPES.has(t.type)).map((t) => mcpAbTest(t, origin, asset));
}

const dayWord = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
const quote = (s: string) => `"${clip(s, 80)}"`;

/** What a version reads: its own text, or, for the control, the page's own text the others replace (as the app shows it). */
function reads(t: McpAbTest, i: number): string | null {
  const v = t.versions[i];
  const own = v.changes.find((c): c is Extract<McpAbChange, { kind: "text" }> => c.kind === "text" && c.to.length > 0);
  if (own) return own.to[0];
  if (!v.control) return null;
  for (const other of t.versions) for (const c of other.changes) if (c.kind === "text" && c.from[0]) return c.from[0];
  return null;
}

/** Two lines of the text answer: the test, then its versions and what the store kept. */
export function abTestLine(t: McpAbTest): string {
  const when = t.status === "live"
    ? `live ${dayWord(t.days)}, since ${t.first_live_at.slice(0, 10)}`
    : `ended ${(t.ended_at ?? t.last_seen_at).slice(0, 10)} after ${dayWord(t.days)}`;
  const versions = t.versions
    .map((v, i) => {
      const said = reads(t, i);
      // The store's own text, quoted; else what the version does, in our words.
      const does = said ? `: ${quote(said)}` : v.described?.summary ? `: ${clip(v.described.summary.replace(/[\s.]+$/, ""), 160)}` : "";
      return `${v.letter} ${v.name}${v.share !== null ? ` (${Math.round(v.share)}%)` : ""}${does}`;
    })
    .join("; ");
  const o = t.outcome;
  const kept = !o ? "" : o.kind === "shipped"
    ? ` Shipped ${o.version} (on the page ${o.seen_at.slice(0, 10)}).`
    : ` Kept the original (on the page ${o.seen_at.slice(0, 10)}).`;
  return `- ${t.id} · ${t.store} · ${t.title} · ${when} · ${t.tool} · ${t.pages.join(", ")}\n  ${versions}.${kept}`;
}
