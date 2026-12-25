// What the wall can be filtered by, and how that state travels in the URL.
//
// One list drives the filter bar, the query and the shareable link, so adding a
// dimension is one entry here rather than three edits in three files.
//
// SEC-16 asks for one more than this: "style". That comes from the AI tagger
// (SEC-12, Lane B) and Block carries no style field yet, so it is absent rather
// than shown as a control that cannot work.

import { PAGE_TYPE_LABEL, labelFor } from "@/lib/blocks";
import { platformChoice, industryLabel } from "@/lib/stores";
import { COLOUR_BUCKETS, COLOUR_LABEL, COLOUR_SWATCH } from "@/lib/colour";
import { API_MODE } from "@/lib/data-source";
import type { WallQuery } from "@/lib/block-source";
import type { Feature } from "@/contracts/api";

export type FilterKey = "host" | "page" | "block" | "vp" | "platform" | "theme" | "app" | "industry" | "country" | "video" | "color" | "ab";

export type FilterSpec = {
  key: FilterKey;
  label: string;
  /** Raw facet value to what a person reads. */
  format: (value: string) => string;
  /** A colour chip beside the option, for the colour filter. */
  swatch?: (value: string) => string | undefined;
  /** Keep the facet's own order (commonest first) instead of sorting by name. */
  byCount?: boolean;
  /** A fixed order for values that have a natural one, like colours. */
  order?: string[];
  /** Long lists get a filter box inside the panel. */
  searchable?: boolean;
  /** Has its own control above the wall instead of a chip in the filter bar. */
  ownControl?: boolean;
};

const COUNTRY_LABEL: Record<string, string> = {
  US: "United States",
  GB: "United Kingdom",
  EU: "Europe (euro store)",
  CA: "Canada",
  AU: "Australia",
  DE: "Germany",
  FR: "France",
  NL: "Netherlands",
  IE: "Ireland",
  ES: "Spain",
  IT: "Italy",
};

export const FILTERS: FilterSpec[] = [
  // One store's blocks. A site profile's "all blocks" link lands here
  // (`/?host=`), and at the full capture it is the quick way to one store.
  { key: "host", label: "Store", format: (v) => v, byCount: true, searchable: true },
  { key: "page", label: "Page", format: (v) => PAGE_TYPE_LABEL[v] ?? v },
  { key: "block", label: "Block", format: labelFor, byCount: true, searchable: true },
  // The Web / Mobile switch above the wall (components/viewport-switch.tsx).
  { key: "vp", label: "Viewport", format: (v) => (v === "mobile" ? "Mobile" : "Desktop"), ownControl: true },
  { key: "platform", label: "Platform", format: platformChoice, byCount: true },
  { key: "theme", label: "Theme", format: (v) => v, byCount: true, searchable: true },
  { key: "app", label: "Apps", format: (v) => v, byCount: true, searchable: true },
  { key: "industry", label: "Industry", format: industryLabel, byCount: true },
  { key: "country", label: "Country", format: (v) => COUNTRY_LABEL[v] ?? v, byCount: true, searchable: true },
  { key: "video", label: "Video", format: (v) => (v === "yes" ? "Has video" : "No video") },
  {
    key: "color",
    label: "Colour",
    format: (v) => COLOUR_LABEL[v] ?? v,
    swatch: (v) => COLOUR_SWATCH[v],
    // Neutrals first, then round the wheel. Alphabetical would put Black next
    // to Blue and read as noise.
    order: COLOUR_BUCKETS.map((b) => b.key),
  },
  // The blocks stores are A/B testing (A/B test tracking brief: "findable on the wall"):
  // what the block viewer's badge says of the block itself (server/ab-tests.ts, withAbTests).
  { key: "ab", label: "A/B test", format: (v) => AB_LABEL[v] ?? v, order: ["live", "ended"] },
];

const AB_LABEL: Record<string, string> = { live: "In a live test", ended: "In a test that ended" };

export const FILTER_KEYS = FILTERS.map((f) => f.key);

/** The filters that are chips in the filter bar. Not A/B test on the sample, which records no tests. */
export const BAR_FILTERS = FILTERS.filter((f) => !f.ownControl && (API_MODE || f.key !== "ab"));

/** One option of a filter: its value, and how many blocks it leaves (null when not counted). */
export type FilterOption = { value: string; count: number | null };

/**
 * A filter's options, from the facets. The A/B test filter offers both its states always, so a picked one can be taken off
 * even when nothing is left in it. Their counts come only with an answer that uses it (server/ab-tests.ts, withAbTests), so
 * no other answer says how many blocks are under test: until one is picked, the states are offered uncounted.
 */
export function optionsOf(spec: FilterSpec, facets: Record<string, { value: string; count: number }[]>): FilterOption[] {
  const listed = facets[spec.key] ?? [];
  if (spec.key !== "ab") return listed;
  return (spec.order ?? []).map((value) => ({ value, count: listed.length ? (listed.find((f) => f.value === value)?.count ?? 0) : null }));
}

/** The filters Free and signed-out viewers keep (the API drops the rest; server/plans.ts). The viewport is the Web / Mobile switch, open to everyone. */
const FREE_FILTERS: ReadonlySet<FilterKey> = new Set<FilterKey>(["host", "block", "vp"]);

/**
 * Whether the viewer is kept from a filter, as /api/blocks keeps them (app/api/blocks/route.ts): every filter but the free
 * ones needs Pro, and the A/B test filter, which says which blocks stores are testing, a plan with A/B tests, as every
 * A/B test answer does.
 */
export function filterLocked(key: FilterKey, access: { can: (feature: Feature) => boolean }): boolean {
  return !FREE_FILTERS.has(key) && !access.can(key === "ab" ? "ab-tests" : "filters");
}

/** Free-text search rides in the URL beside the filters. */
export const SEARCH_KEY = "q";

export type Selected = Partial<Record<FilterKey, string[]>>;

/** Read the whole filter state out of a URL. Multi-value is comma separated. */
export function readSelected(params: URLSearchParams): Selected {
  const selected: Selected = {};
  for (const key of FILTER_KEYS) {
    const raw = params.get(key);
    if (!raw) continue;
    const values = raw.split(",").map((v) => v.trim()).filter(Boolean);
    if (values.length) selected[key] = values;
  }
  return selected;
}

/** Put one dimension's selection back into a URL, dropping it when empty. */
export function writeSelected(params: URLSearchParams, key: FilterKey, values: string[]): URLSearchParams {
  const next = new URLSearchParams(params.toString());
  if (values.length) next.set(key, values.join(","));
  else next.delete(key);
  return next;
}

/** Add or remove one value, which is what ticking a box does. */
export function toggleValue(current: string[] | undefined, value: string): string[] {
  const list = current ?? [];
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export function countSelected(selected: Selected): number {
  return FILTER_KEYS.reduce((n, key) => n + (selected[key]?.length ?? 0), 0);
}

/** The query the wall runs. Comma separated, exactly as /api/blocks expects. */
export function toQuery(selected: Selected, search: string): WallQuery {
  const query: WallQuery = {};
  for (const key of FILTER_KEYS) {
    const values = selected[key];
    if (values?.length) query[key] = values.join(",");
  }
  const trimmed = search.trim();
  if (trimmed) query.q = trimmed;
  return query;
}
