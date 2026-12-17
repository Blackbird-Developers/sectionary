// CONTRACT v1 · the HTTP API between the platform (Lane B) and the web app
// (Lane C). Until the endpoints exist the web app reads /sample/*.json, which
// carries the same item shapes. See docs/CONTRACTS.md for the rules.

import type { Block, Viewport } from "./block";
import type { Benchmark, StoreDesignProfile } from "./design";
import type { BlockStyle, OutlineNode } from "./manifest";
import type { Store } from "./store";

export const CONTRACT_VERSION = 1;

/** Cursor pagination everywhere: opaque cursor in, next cursor (or null) out. */
export type Page<T> = { items: T[]; nextCursor: string | null; total: number };

/** GET /api/blocks · every filter is optional and multi-value filters are comma-separated. */
export type BlocksQuery = {
  page?: string;
  block?: string;
  vp?: Viewport;
  platform?: string;
  theme?: string;
  app?: string;
  industry?: string;
  country?: string;
  host?: string;
  q?: string;
  cursor?: string;
  /** Default 60, maximum 200. */
  limit?: number;
};
export type BlocksResponse = Page<Block> & { facets?: Record<string, { value: string; count: number }[]> };

/** GET /api/stores */
export type StoresQuery = { platform?: string; industry?: string; country?: string; q?: string; sort?: "rank" | "brand" | "platform" | "industry"; cursor?: string; limit?: number };
export type StoresResponse = Page<Store>;

/** GET /api/sites/[host] */
export type SiteProfile = {
  store: Store;
  /** `name`: what the page is when its type does not say ("about", "landing": lib/page-names.ts PAGE_NAMES). Absent when nobody knows more than its type. */
  pages: { url: string; type: string; name?: string; title: string | null; capturedAt: string; desktop: string | null; mobile: string | null; blocks: number }[];
  captures: { capturedAt: string; pages: number }[];
};

/**
 * Boards (additive, M3). Until accounts exist a board is owned by whoever holds
 * its edit token: POST /api/boards returns it once, and every write sends it as
 * the `x-board-token` header. `shareSlug` is the public read-only link
 * (/b/<slug>), live while `shared` is true.
 */
export type BoardItem = {
  /** What was saved: a block (blockId, block) or, since migration 16, a whole site (host, site). Absent means "block". */
  kind?: "block" | "site";
  /** The block's id; null for a site item. */
  blockId: string | null;
  /** The saved site's host; null (or absent) for a block item. */
  host?: string | null;
  note: string | null;
  position: number;
  block: Block | null;
  /** The saved site's store, null when it has left the library. */
  site?: Store | null;
};
export type Board = {
  id: string;
  /** "folder": named, ordered, shareable (every board before migration 16). "library": the account's one Saved list. Absent means "folder". */
  kind?: "folder" | "library";
  name: string;
  description: string | null;
  shareSlug: string;
  shared: boolean;
  createdAt: string;
  updatedAt: string;
  items: BoardItem[];
  /** Saves taken off this board because their store asked to be removed (docs/STORE-REMOVAL.md). Absent or 0: none. */
  removedItems?: number;
};
/** POST /api/boards body. The response is BoardCreated (201). `kind: "library"` returns the account's Saved list, made if it has none. */
export type BoardCreate = { name: string; description?: string | null; kind?: "folder" | "library" };
export type BoardCreated = { board: Board; token: string };
/** PATCH /api/boards/[id]. `order` is the complete list of item keys (a block's id, a site's host) in their new order. */
export type BoardPatch = { name?: string; description?: string | null; shared?: boolean; order?: string[] };
/**
 * POST /api/boards/[id]/items adds a block, or a site by `host` (idempotent). PATCH and DELETE
 * /api/boards/[id]/items/[key] take the item's key: a block's id, or a site's host.
 */
export type BoardItemAdd = { blockId?: string; host?: string; note?: string | null };
/** GET /api/share/[slug] · what a client sees: no ids, no tokens, only shared boards. */
export type SharedBoard = { name: string; description: string | null; updatedAt: string; items: { note: string | null; block: Block }[] };

/**
 * GET /api/blocks/[id]/history · the time machine. Every capture of the block's
 * page, newest first, with the block that best matches this one in each
 * capture (same viewport and type, nearest position), or null when the page no
 * longer has one.
 */
export type BlockHistory = {
  blockId: string;
  page: { host: string; url: string; type: string; title: string | null };
  captures: {
    capturedAt: string;
    /** Full-page screenshot for the block's viewport, when known: the top slice when the page is stored in slices (see fullPageParts). */
    fullPage: { src: string; w: number; h: number } | null;
    /** Additive: every slice of the full page, top to bottom, when a tall page is stored as several files. */
    fullPageParts?: { src: string; w: number; h: number }[];
    /** Additive: the capture's blocks that move (each with its `clip`), with `top`, where each starts on the page in CSS pixels. */
    clips?: (Block & { top: number })[];
    block: Block | null;
    /** Block counts that changed against the previous capture (both viewports), when the importer recorded a diff. */
    diff: { added: number; removed: number; changed: number } | null;
    /**
     * Additive (migration 0045): a capture a newer approval replaced. Its date and diff stay; `block` and `fullPage`
     * are null, because a replaced picture is not shown to users (staff see it).
     */
    withheld?: true;
  }[];
};

/**
 * A/B tests (additive, A/B test tracking brief): seen from one block, a test
 * changes the block itself, runs on its page, or runs elsewhere on the store.
 */
export type AbWhere = "block" | "page" | "store";

/** What a variation changes, as it may be shown: the text it swaps, or a sentence of ours. Never class names, selectors, addresses or code. */
export type AbChangeShown = { kind: "text"; from: string[]; to: string[] } | { kind: "note"; text: string };

/**
 * A picture of one version, made by Blimp: the block as this version shows it, pictured in our own
 * browser from the page we captured (src/ab-versions.ts), never a picture taken from the store.
 */
export type AbVersionPicture = {
  /** The picture and its 600px thumbnail, as a block's src and thumb. */
  src: string;
  thumb: string | null;
  /** Pixels of the picture, when known. */
  width: number | null;
  height: number | null;
};

export type AbVariationShown = {
  name: string;
  control: boolean;
  /** Share of the test's visitors, 0 to 100, when the tool says. */
  share: number | null;
  changes: AbChangeShown[];
  /** This version on this page, pictured by Blimp; null when no picture was made of it. */
  picture: AbVersionPicture | null;
  /**
   * What this version does, in plain words (additive): written by Claude from the test's own settings
   * (platform/src/ab-describe.ts). Absent or null when it was not described, or when it touches a price,
   * shipping or an offer.
   */
  described?: AbDescribedShown | null;
};

/**
 * A version's changes in plain words, as the version panel lists them (additive). `part` is the part of the
 * page, `change` what happens to it, `colors` the colours it sets (#rrggbb). Never class names, selectors,
 * addresses or code.
 */
export type AbDescribedShown = {
  summary: string;
  items: { part: string; change: string; colors: string[] }[];
};

/**
 * One A/B test as the block viewer's "A/B test" panel shows it. Only content,
 * redirect and theme tests that were live for shoppers (the display rules: the
 * view ab_tests_shown, platform migration 0033); never a price, shipping or
 * offer test, the testing tool's ids or its configuration.
 */
export type AbTestShown = {
  /** Ours, not the testing tool's. */
  id: string;
  /** The testing tool, by name ("Intelligems"). */
  tool: string;
  type: "content" | "redirect" | "theme";
  status: "live" | "ended";
  where: AbWhere;
  /** Our words for it: "Headline test on the home page". */
  title: string;
  /** Where it runs, in plain words: ["Home page"], ["Every page"]. */
  pages: string[];
  /** Who takes part: countries (ISO 3166 alpha-2) and devices. Any other rule is only counted. */
  audience: { countries: string[]; excludedCountries: string[]; devices: string[]; otherRules: number };
  /** The first pass that found it live, the last that found it, and when it was marked ended (ISO 8601). */
  firstLiveAt: string;
  lastSeenAt: string;
  endedAt: string | null;
  /** Days it was seen live, the first and the last counted. */
  days: number;
  /** Control first. */
  variations: AbVariationShown[];
  /**
   * The variation our capture of this block shows (an index into variations): as the capture recorded it when it
   * pictured the versions, else when the block's text tells; null when neither can.
   */
  captured: number | null;
  /** For an ended test, what the store kept, from our first capture of its pages after the end; null while none says. */
  outcome: AbOutcome | null;
  /**
   * When the pictures of its versions were made (ISO 8601), when they come from another capture of the block's page
   * than the block's own: the page was captured again since, or the test is over. Blimp pictures only live tests.
   * Absent when they come from the block's own capture, or there are none.
   */
  picturedAt?: string;
};

/**
 * What the store kept once a test ended (the brief's "shipped variation"), as our first capture of the test's pages
 * after the end shows it, read from text changes only: an observation, never a result. "shipped": the page showed a
 * variation; "kept": it showed the original. We never say a version won.
 */
export type AbOutcome = {
  kind: "shipped" | "kept";
  /** The version the page showed, an index into `variations`; null for the original when no version is marked control. */
  variation: number | null;
  /** The block of that capture that showed it; `block.capturedAt` is when we saw it. */
  block: AbTestBlock;
};

/**
 * GET /api/blocks/[id]/tests · the A/B tests of the block's store that may be
 * shown, the ones on this block first, then its page, then the rest of the
 * store. Signed-in viewers (as opening a block needs).
 */
export type BlockTests = {
  blockId: string;
  /**
   * The viewer's badge: the store runs a live test (where: the closest to this
   * block), or an ended one ran on this block or its page. "shipped": this
   * block, captured after a test ended, shows the variation the store kept
   * (where: block); a live test of this very block still comes first. Null: no
   * badge, and no tests listed.
   */
  badge: { state: "live" | "ended" | "shipped"; where: AbWhere } | null;
  /** How many tests the panel lists. */
  count: number;
  /** Null when the viewer's plan does not include A/B tests: the panel offers Pro instead. */
  tests: AbTestShown[] | null;
};

/**
 * The block a test changes, as far as we can tell from the store's approved captures: the one Blimp pictured
 * its versions on, else the first block of the store's live pages that holds a text the test changes.
 */
export type AbTestBlock = {
  blockId: string;
  /** The page it is on, as the store page lists it. */
  pageUrl: string;
  pageType: string;
  viewport: "desktop" | "mobile";
  /** When that capture was made (ISO 8601). */
  capturedAt: string;
};

/**
 * One test on the store page's "A/B tests" tab: as the block panel shows it, but seen from the store, so
 * there is no `where`. `captured` is the version the capture of `block` shows, and each variation's
 * `picture` is of that block.
 */
export type SiteTestShown = Omit<AbTestShown, "where"> & {
  block: AbTestBlock | null;
};

/**
 * GET /api/sites/[host]/tests · the store's A/B tests over time, for the store page's "A/B tests" tab: live
 * ones first, the newest first, then ended ones, the most recently seen first. The same display rules as
 * the block panel (the view ab_tests_shown). Signed-in viewers (as opening a block needs).
 */
export type SiteTests = {
  host: string;
  /** How many tests the tab lists, and how many of those are live. */
  count: number;
  live: number;
  /** Null when the viewer's plan does not include A/B tests: the tab offers Pro instead. */
  tests: SiteTestShown[] | null;
  /** How the store tests, from the tests the tab lists; null with none, and whenever `tests` is null. */
  summary: SiteTestsSummary | null;
};

/**
 * What a test changes, as our name for it says first ("Headline test on the home page"): a headline, other copy, an
 * image, the layout (part of the page hidden), something else on the page ("content"), the theme, or the whole page
 * (a redirect test).
 */
export type AbTestKind = "headline" | "copy" | "image" | "layout" | "content" | "theme" | "page";

/**
 * How a store tests (A/B test tracking brief, "Work out what happened": testing intensity per store), worked out from
 * the tests the store page's tab lists, so from tests that may be shown only. Our record starts with our first pass, so
 * the oldest quarter may be a part one.
 */
export type SiteTestsSummary = {
  /** The first day we saw one of its tests live (ISO 8601). */
  since: string;
  /** How many of its tests went live in each calendar quarter (UTC, "2026-Q4"), the last eight at most, oldest first, this one last. */
  quarters: { quarter: string; started: number }[];
  /**
   * Its ended tests: how many, the median days one ran (as each test's `days` counts them; null with none), and what our
   * first capture after the end shows the store kept (AbOutcome): a version shipped, or the original kept.
   */
  ended: { count: number; medianDays: number | null; shipped: number; kept: number };
  /** What its tests change (AbTestKind), the commonest first. */
  kinds: LibraryTestFacet[];
  /** Where they run (AbPageKind), in the order a shopper walks a store. A test can run on several kinds. */
  pages: LibraryTestFacet[];
};

/**
 * Where a test runs, as the library's page filter sorts it: the home page, collection, product or cart
 * pages, other pages, or every page of the store. A test can run on several kinds.
 */
export type AbPageKind = "home" | "collection" | "product" | "cart" | "other" | "every";

/** The store a test of the library's list belongs to. `industry` is its key in INDUSTRY_LABEL (lib/stores.ts). */
export type AbTestStore = { host: string; brand: string; industry: string | null };

/** One test on the library's "A/B tests" page: as the store page's tab shows it, with its store. */
export type LibraryTestShown = SiteTestShown & { store: AbTestStore };

/** One value of a filter, and how many tests choosing it would list. */
export type LibraryTestFacet = { value: string; count: number };

/**
 * GET /api/tests · the library's A/B tests, for the "A/B tests" page: `status=live` (the default) lists the
 * tests running now, the newest first; `status=ended`, those that ended in the last 180 days, the most
 * recently seen first. `industry` and `platform` (the store's), `page` (an AbPageKind), `block` (the type of
 * the block the test changes, as the wall has it) and `type` (content, redirect or theme) filter them;
 * `offset` pages through them, LIBRARY_PAGE (24) at a time. The same display rules as the store page's tab;
 * signed-in viewers (as opening a block needs).
 */
export type LibraryTests = {
  status: "live" | "ended";
  /** How many live and how many ended tests match the filters: the page's switch. */
  totals: { live: number; ended: number };
  /** How many match the filters. */
  count: number;
  /**
   * Each filter's values, and how many tests each would leave with the other filters as they are: also what is tested
   * most, by page and by block (the brief's "across the library"). `block` counts only tests whose block the wall
   * shows: a test of a whole page (redirect, theme) or of a block we could not find has none.
   */
  facets: { industry: LibraryTestFacet[]; platform: LibraryTestFacet[]; page: LibraryTestFacet[]; block: LibraryTestFacet[]; type: LibraryTestFacet[] };
  offset: number;
  /** The offset of the next page, or null on the last. */
  next: number | null;
  /** Null when the viewer's plan does not include A/B tests: the page offers Pro instead. */
  tests: LibraryTestShown[] | null;
};

/**
 * Following stores (additive, A/B test tracking brief, "Later"): an account follows a store to hear when it starts
 * or ends an A/B test, in the app (Alerts) and by email (`FollowEmail`). Any signed-in account, on any plan; what it
 * hears about a test follows its plan, as the app shows it.
 */
export type FollowEmail = "weekly" | "daily" | "off";

/** A store an account follows, with how many of its tests are live now. */
export type FollowedStore = AbTestStore & { followedAt: string; live: number };

/**
 * GET /api/follows · the stores the account follows, the latest followed first; `max`, how many it may follow;
 * `email`, what it gets by email about them. PATCH /api/follows with `{ email }` changes that. 401 when signed out.
 */
export type Follows = { items: FollowedStore[]; max: number; email: FollowEmail };

/** PUT /api/follows/[host] follows a store, DELETE stops: the answer, with how many stores the account follows now. */
export type FollowState = { host: string; following: boolean; count: number };

/** What happened to a test: it went live (its first pass seen live), or it ended. */
export type AbEvent = { kind: "started" | "ended"; at: string };

/** One test of a store the account follows, by what last happened to it. */
export type AbAlert = {
  testId: string;
  store: AbTestStore;
  /** The latest event in the window, and all of them, oldest first. */
  event: AbEvent;
  events: AbEvent[];
  /** It happened after the account last looked (`seenAt`). */
  fresh: boolean;
  /** The test as the library's page shows it, with what the store kept once it ended; null for a plan without A/B tests. */
  test: LibraryTestShown | null;
};

/**
 * GET /api/alerts · the tests of the stores the account follows that went live or ended in the last `days` (30),
 * the latest first: `items` lists the latest 50 of `total`. `unread` counts those that did after `seenAt`, which
 * POST /api/alerts/seen sets to now (the "A/B tests" page's Following tab does when it opens). `following`, how
 * many stores the account follows. `?count=1` answers `{ unread }` alone, for the nav. Signed-in accounts; 401
 * when signed out.
 */
export type Alerts = { items: AbAlert[]; total: number; unread: number; seenAt: string | null; following: number; days: number };

/**
 * POST /api/brief · "copy as design brief". Streams text/plain (Markdown). The
 * `x-brief-source` response header says `claude` or `template` (no API key on
 * the server, so the brief is assembled from the block's metadata).
 */
export type BriefTarget = "claude-code" | "cursor" | "designer";
/** One block, or a whole page: its blocks of one viewport in page order (at most 40). */
export type BriefRequest = { blockId: string; target: BriefTarget } | { blockIds: string[]; target: BriefTarget };

/**
 * Accounts and plans (additive, M4 · SEC-27, SEC-28). Sign-in is a magic link;
 * the session is an httpOnly cookie, so the browser sends it with every
 * same-origin request and the API needs no token header.
 *
 * GET /api/account · `{ account: Account | null }` (null when signed out).
 * GET /api/boards · `{ items: Board[] }`, the signed-in account's boards (401 when signed out).
 * Board writes from a signed-in account need no `x-board-token`; a token board
 * opened by a signed-in account becomes that account's. With plan gates on,
 * creating and adding to boards answers 401 `SIGN_IN_REQUIRED` or 402
 * `PLAN_REQUIRED` for Free.
 */
export type Plan = "free" | "pro" | "team";
export type Account = {
  id: string;
  email: string;
  plan: Plan;
  /** Paddle subscription status (active, trialing, past_due, paused, canceled), null if never subscribed. */
  planStatus: string | null;
  seats: number;
  renewsAt: string | null;
  /** Set when the plan ends at this time (cancelled, running to the end of the period). */
  cancelAt: string | null;
  /** End of the seven-day Pro trial every account starts with. */
  trialEndsAt: string | null;
  /** What the account gets today: `plan`, or "pro" while the trial runs. */
  access: Plan;
  /** Two-step sign-in with an authenticator app is on. */
  twoStep: boolean;
  /** The questions after the first sign-in ("What do you do?") were answered or skipped. */
  onboarded: boolean;
  /** From Google sign-in; null for an email-only account. */
  name: string | null;
  avatarUrl: string | null;
  /** Present and true for staff only: the app shows them the review controls. The server checks again on every review route. */
  staff?: boolean;
};
/** Pro-only things the UI locks for Free and signed-out viewers ("open" is opening a block at all). */
// "mcp": the MCP server at /api/mcp with an API key (SEC-31). Pro and Team (owner decision, 18 Nov 2026).
// "ab-tests": what a store's A/B tests change, in the block viewer's "A/B test" panel. Pro and Team for
// now, like the time machine: which plan gets it is the A/B test brief's open question 3.
export type Feature = "open" | "brief" | "history" | "boards" | "filters" | "copy-image" | "source-link" | "full-images" | "mcp" | "ab-tests";
/**
 * `gates` is false while PLAN_GATES is off (everything open). `features` is
 * what this viewer may use, signed out included.
 */
export type AccountResponse = { account: Account | null; views?: { used: number; limit: number | null }; gates?: boolean; features?: Feature[] };
/**
 * POST /api/views · `{ blockId }` when the detail view opens a block. The Free
 * plan's daily cap: `allowed: false` means show the upgrade prompt instead of
 * the block. `limit` is null when the viewer has no cap.
 */
export type ViewCheck = { allowed: boolean; used: number; limit: number | null; plan: Plan | null;
  /** Why not: signed out (opening a block needs an account) or today's cap is used up. */
  reason?: "SIGN_IN_REQUIRED" | "LIMIT" };

/**
 * Design data (additive, SEC-31 brief section 8). The same readers as the MCP
 * server, so both serve the same numbers. Measurements only, never source:
 * no HTML, CSS, class names or element ids. Missing data is null, never guessed.
 */

/**
 * GET /api/blocks/[id] · one Block plus its tagger output and, for captures
 * made with design metadata, its measured style and outline. The tagger
 * fields are null (and the lists empty) until the block is tagged; `style` and
 * `outline` are null for captures made before design metadata was collected.
 */
export type BlockDetail = Block & {
  capturedAt: string | null;
  blockType: string | null;
  pageRole: string | null;
  styleTags: string[];
  patterns: string[];
  /** The tagger's 200-character description. */
  description: string | null;
  /** The tagger version that wrote the fields above, null when untagged. */
  taggerVersion: string | null;
  style: BlockStyle | null;
  outline: OutlineNode[] | null;
};

/**
 * GET /api/sites/[host]/design · the store design profile (L3) and its
 * `summary`. `design` is null, with `note`, until a capture made with design
 * metadata is imported. The store's own accessibility signals go to signed-in
 * accounts only: signed out, `design.accessibility` is null and
 * `accessibilityNote` says why (benchmarks across stores stay public).
 */
export type SiteDesign = {
  host: string;
  brand: string;
  industry: string | null;
  design: (Omit<StoreDesignProfile, "accessibility"> & { accessibility: StoreDesignProfile["accessibility"] | null }) | null;
  builtAt: string | null;
  note?: string;
  accessibilityNote?: string;
};

/**
 * GET /api/benchmarks?industry=&page=&vp=&metric= · what is typical (L4).
 * `industry` and `page` default to "all", `vp` to desktop; `metric` is
 * comma-separated, every published metric when left out. Only rows measured
 * over at least `minN` stores exist, each with its `n`. `stores` is how many
 * stores have that page captured, so an empty `items` can say why.
 */
export type BenchmarksQuery = { industry?: string; page?: string; vp?: Viewport; metric?: string };
export type BenchmarksResponse = { industry: string; pageType: string; viewport: Viewport; stores: number; minN: number; items: Benchmark[] };

/** GET /api/taxonomy · the closed lists behind the filters, with what each value means, and how much of the library is tagged. */
export type Taxonomy = {
  blockTypes: { value: string; group: "global" | "ecommerce"; meaning: string }[];
  pageRoles: { value: string; meaning: string }[];
  styleTags: string[];
  industries: string[];
  pageTypes: { value: string; pages: number }[];
  platforms: { value: string; stores: number }[];
  viewports: Viewport[];
  tagging: { blocks: number; tagged: number; taggerVersion: string };
};

/** Every error response, any endpoint. */
export type ApiError = { error: string; code?: string };
