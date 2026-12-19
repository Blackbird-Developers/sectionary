// A block's layout (migration 0059): how it is arranged, next to its type, which says what it is for.
// "Hero" and "How it works" are types; "image beside text" and "grid" are layouts, and a hero can be either.
//
// A closed list, like the block types. Only people set a layout so far (a reviewer correcting a block,
// server/reviews.ts): neither tagger writes it.
//
// Pure, with no imports: the web app, its tests and the platform scripts all read this one file.

/** Every layout, with the one line that says what it means. */
export const LAYOUTS = {
  "image-beside-text": "an image on one side and copy on the other",
  "text-over-image": "copy on top of a full-width image or video",
  "text-only": "copy with no image",
  "single-media": "one image or one video on its own",
  columns: "a few pieces of copy side by side",
  grid: "items in rows and columns",
  carousel: "items in one row that slides",
  list: "items stacked one under another",
  steps: "numbered steps or a timeline",
  "accordion-tabs": "content that opens in an accordion or in tabs",
  table: "rows and columns of text to compare",
  strip: "a thin band across the page",
  form: "fields to fill in",
} as const;
export type Layout = keyof typeof LAYOUTS;
export const LAYOUT_KEYS = Object.keys(LAYOUTS) as Layout[];
export const isLayout = (value: unknown): value is Layout => typeof value === "string" && Object.hasOwn(LAYOUTS, value);

/** "image-beside-text" as "Image beside text". */
export const layoutLabel = (key: string) => {
  const words = key === "accordion-tabs" ? "accordion or tabs" : key.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * Block types that name an arrangement, not a purpose, with the layout each one stands for. They stay in the
 * type list (the tagger and the API still use them), but the picker sets them apart and offers the layout.
 */
export const LAYOUT_LIKE_TYPES: Record<string, Layout> = { "image-with-text": "image-beside-text", video: "single-media" };

/** The layout a waiting retag proposes ("none": clear it), or the block's own when it proposes none. Undefined stays undefined: the layout step is off. */
export const layoutToStartFrom = (proposedLayout: string | null | undefined, own: string | null | undefined): string | null | undefined =>
  own === undefined ? undefined : proposedLayout == null ? own : proposedLayout === NO_LAYOUT ? null : proposedLayout;

/** What a review record keeps when a retag cleared the layout: null there means the retag left it alone. */
export const NO_LAYOUT = "none";
