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
 * Competitor Watch (additive): an account picks a few stores, each store's home page is checked once a week, and the
 * account gets one private weekly issue. Separate from following stores, which is about A/B tests and has its own
 * limit. Every route below answers 404 until WATCH_UI is on, 401 signed out, and only ever the account's own records,
 * `private, no-store`. Another account's issue is a 404. Not in the MCP.
 */
export type WatchGoal = "increase-paid-subscriptions";
/** The page as it is checked: one address, seen from one market on one screen size. */
export type WatchView = { url: string; market: string; viewport: Viewport };

export type WatchFindingKind = "headline" | "button" | "offer" | "section-changed" | "section-added" | "section-removed";
/** One reviewed change. `fact` is what was seen; `interpretation` is a person's or a template's reading of it, kept apart. */
export type WatchFinding = {
  id: string;
  kind: WatchFindingKind;
  before: string | null;
  after: string | null;
  fact: string;
  interpretation: string | null;
  /** The page it was seen on, and the two checks it lies between. */
  source: string;
  beforeAt: string | null;
  afterAt: string;
  /** A reviewer changed its words after approving it. */
  corrected: boolean;
  /**
   * Where the change is on the two pictures of a store's history: the section it is about on the earlier page's
   * picture (the week's `beforeShot`) and on this week's (`shot`), in that picture's own pixels. Null where that page
   * has no such section (a section added has no "before") or that picture is not shown. Only the history gives them.
   */
  beforeBox?: WatchBox | null;
  afterBox?: WatchBox | null;
};

/** A place on a picture, in the picture's own pixels from its top. Outlines are drawn across its whole width. */
export type WatchBox = { top: number; height: number };

/**
 * The picture Watch took of a store's page for one weekly check: a JPEG, `width` by `height` pixels. `url` is a path
 * of this app (GET /api/watch/[profileId]/shots/[checkId]), never an address in storage: the route answers only an
 * account that watches the store, only for a check a person approved, and 404 otherwise. Its answer is private and
 * never kept by a browser or a CDN. In the staff review queue the path is another one, for staff only.
 */
export type WatchShot = { url: string; width: number; height: number };

/** A store the account watches. */
export type WatchedStore = {
  profileId: string;
  host: string;
  brand: string;
  view: WatchView;
  goal: WatchGoal;
  since: string;
  /** "paused": the weekly check is not running, "unavailable": the store can no longer be shown. */
  status: "checked-weekly" | "paused" | "unavailable";
  /** False when the account watches more stores than its plan allows now: the longest watched ones stay in the issue. */
  inIssue: boolean;
  lastChecked: string | null;
  /** The Monday the next check's week starts on; null when none is planned. */
  nextWeek: string | null;
  /** True while the store is checked weekly and no issue of this account's has had it yet, whatever was seen there before. */
  firstPending: boolean;
  /** The newest reviewed change, so a store just added has something to show at once. */
  latest: WatchFinding | null;
};

/** GET /api/watch · the stores the account watches, the longest watched first. `limit`: how many its plan allows. */
export type WatchList = { used: number; limit: number; stores: WatchedStore[] };

/**
 * PUT /api/watch/[profileId] with `{ goal?, replace? }` watches a store, in place of the one `replace` names (a
 * profileId) when given; DELETE stops. Both answer WatchList. 409 WATCH_FULL when every place is taken, 404 for a
 * store that is not checked weekly.
 */
export type WatchChange = { goal?: WatchGoal; replace?: string };

/**
 * GET /api/watch/coverage?store=<address> · whether a store can be watched. "weekly": yes, `profileId` is what to PUT.
 * "library": Blimp has the store but does not check it weekly. "paused", "unknown": not now. "unavailable": the store
 * may not be asked for or watched (it is blocked, or a Blimp admin removed it); the page says "This store is currently
 * unavailable." and offers no form. It never says why, and never says whether anyone else watches it.
 */
export type WatchCoverage = {
  host: string;
  brand: string;
  status: "weekly" | "library" | "paused" | "unknown" | "unavailable";
  profileId: string | null;
  view: WatchView | null;
  lastChecked: string | null;
};

/**
 * What one store's check came to that week. Each is told in its own words (lib/watch.ts):
 * "baseline" the first check, nothing to compare with yet · "changed" · "quiet" checked, nothing material changed ·
 * "pending" checked, waiting for review · "waiting" not checked yet · "missed" the check did not work ·
 * "unsure" checked, but too different from last time to compare fairly · "paused" · "unavailable".
 */
export type WatchState = "baseline" | "changed" | "quiet" | "pending" | "waiting" | "missed" | "unsure" | "paused" | "unavailable";
export type WatchIssueStore = {
  profileId: string;
  host: string;
  brand: string;
  view: WatchView;
  state: WatchState;
  /** One plain sentence saying what that means for this store. */
  note: string;
  checkedAt: string | null;
  /** The last approved check before this one, or of a store whose check was missed. */
  lastChecked: string | null;
  findings: WatchFinding[];
};

export type WatchAnswer = "save" | "tested" | "pass" | "report-error";
export type WatchIssueSummary = { id: string; week: string; title: string; changes: number; checked: number; stores: number };
/** GET /api/watch/issues · the account's issues, the newest first. */
export type WatchIssues = { items: WatchIssueSummary[] };
/**
 * One idea for the whole issue (additive): a dated example from a store in another category with one test to try, or why
 * there is none. Worked out again from the current records on each read (server/watch-recommend.ts), so a correction, a
 * withdrawal or an example taken down changes it in every issue. Absent while no library of reviewed examples is on,
 * and for an issue with nothing to hang it on.
 */
export type WatchRecommendation = {
  /** The change it is about. Null in a quiet week: an idea from the library then, about no store the account watches. */
  findingId: string | null;
  idea: {
    source: { brand: string; category: string; observedAt: string; headline: string; evidence: string };
    /** The shopper question the change and the example share, and how each speaks to it. */
    question: string;
    connection: string;
    limit: string;
    experiment: { change: string; holdFixed: readonly string[]; metric: string; downside: string; skip: string };
  } | null;
  /** Why there is no example and no test; null when there are. */
  reason: string | null;
  /** The example is made up: only ever in a private test. */
  madeUp: boolean;
};
/**
 * GET /api/watch/issues/[id] · one issue. `answers`: what the account said about each finding, by finding id, and
 * `notes`: what it wrote beside its answer (additive). Both are private to it.
 */
export type WatchIssue = WatchIssueSummary & {
  goal: WatchGoal; items: WatchIssueStore[]; answers: Record<string, WatchAnswer>; notes?: Record<string, string>; recommendation?: WatchRecommendation;
};
/** POST /api/watch/issues/[id]/feedback with `{ findingId, answer, note? }`, or `answer: null` to take it back. Answers `{ answers }`. */
export type WatchFeedback = { findingId: string; answer: WatchAnswer | null; note?: string };

/**
 * Asking for a store Watch does not check yet (additive). Both routes answer 404 until WATCH_UI and WATCH_REQUESTS are
 * on and for an account outside the pilot, 401 signed out, and only ever the account's own request, `private, no-store`.
 *
 * GET  /api/watch/requests?store=<address>          WatchRequest
 * POST /api/watch/requests with WatchRequestSave    WatchRequest. Safe to repeat: asked again, the open request is found
 *      and nothing is added. 400 when it is not a store's address, 409 WATCH_REQUESTS_FULL when the account has too many open,
 *      409 WATCH_UNAVAILABLE ("This store is currently unavailable.") when the store may not be asked for: nothing was saved.
 *
 * "none": nothing asked. "requested": saved, and all there is to say while it is open, whatever happens behind it
 * (waiting for a place, a check that failed or was rejected, a publication that did not go through). "declined":
 * staff's final no, with `declineReason`, written for the customer; the account may ask again with the same POST.
 * "published": the store can be watched, and `profileId` is what to PUT (null if it has been paused since).
 * "unavailable": the store may not be asked for or watched, whatever was asked before; the same as the lookup's
 * "unavailable", checked again here and again when a request is saved. No reason is given.
 * It never says whether anyone else asked.
 *
 * `kind` is the type of the account's own request, kept with it, so the right words survive a reload: "index" for a
 * store the library did not have ("Site Indexing Requested"), "monitor" for a store the library had without a weekly
 * check ("Weekly Monitoring Requested"). The server decides it when the request is saved. Null when the account has no
 * request for the store ("none", "unavailable", and "published" for an account that never asked).
 */
export type WatchRequestStatus = "none" | "requested" | "declined" | "published" | "unavailable";
export type WatchRequestKind = "index" | "monitor";
export type WatchRequest = { host: string; status: WatchRequestStatus; kind: WatchRequestKind | null; declineReason: string | null; profileId: string | null };
export type WatchRequestSave = { store: string; goal?: WatchGoal };

// Staff's view of what was asked for (Competitor Watch, additive). Staff only, and a 404 to everyone else and until
// WATCH_REVIEW is on. One row a storefront, however many accounts asked: it says how many wait, never who.
//
// GET  /api/reviews/watch/requests          WatchRequestQueue
// POST /api/reviews/watch/requests/[id]     WatchRequestDecision   answers WatchRequestQueue; 409 when it can no longer be decided so
export type WatchRequestQueueItem = {
  id: string;
  host: string;
  view: WatchView;
  /** "waiting": not admitted yet. "admitted": its weekly checks run. "published": can be watched. "declined": staff said no. */
  state: "waiting" | "admitted" | "published" | "declined";
  /** Accounts whose request is open. */
  waiting: number;
  firstAsked: string;
  /** Why it still waits, or could not be published. Staff only. */
  hold: string | null;
  /** Weekly checks approved so far (two comparable ones are needed), and how the newest check stands. */
  approved: number;
  lastCheck: { week: string; state: string; problem: string | null } | null;
  /** The last decline: the reason the customers were given, and staff's own note. */
  declined: { reason: string; note: string | null; at: string } | null;
};
export type WatchRequestQueue = { items: WatchRequestQueueItem[] };
/** `decline`: the final no, with the reason written for the customer (3 to 500 characters); `note` stays with staff. `retry`: reopen a declined one. */
export type WatchRequestDecision = { decline: true; customerReason: string; note?: string } | { retry: true };

// Staff review of weekly checks (Competitor Watch, additive). Staff only, and a 404 to everyone else and until
// WATCH_REVIEW is on. It never says who watches a store, or how many.
//
// GET  /api/reviews/watch                  WatchReviewQueue
// POST /api/reviews/watch/[checkId]        WatchCheckDecision   answers WatchReviewQueue; 409 when it was already decided
// POST /api/reviews/watch/findings/[id]    WatchFindingChange   answers WatchReviewQueue
// GET  /api/reviews/watch/[checkId]/shot   a JPEG: the picture of a check that waits for review, or of the one it is compared with

/** One section of the page as a check read it, top to bottom. */
export type WatchSeen = { type: string; headline: string | null; text: string; button: string | null };
export type WatchReviewItem = {
  id: string;
  host: string;
  brand: string;
  view: WatchView;
  /** The Monday its week starts on. */
  week: string;
  outcome: "baseline" | "changed" | "unchanged" | "not-comparable";
  /** Why two checks cannot be compared, in words. */
  problem: string | null;
  seenAt: string;
  /** When the check it is compared with was made; null for a first one. */
  previousAt: string | null;
  before: WatchSeen[];
  after: WatchSeen[];
  /** Where each change is on the two pictures below, as in a store's history. */
  findings: Pick<WatchFinding, "id" | "kind" | "before" | "after" | "fact" | "interpretation" | "beforeBox" | "afterBox">[];
  /**
   * The picture this check took and the one of the check it is compared with (additive). Their `url` is a staff path,
   * GET /api/reviews/watch/[checkId]/shot, which answers only while this check waits for review. Null where a check
   * took none or none can be served.
   */
  shot?: WatchShot | null;
  beforeShot?: WatchShot | null;
  /** An earlier week of this store waits too, and is decided first. */
  behind: boolean;
};
/**
 * The shopper question a person gave a change (one of lib/watch-questions.ts) and how the change speaks to it, in one
 * sentence the customer reads (additive). It belongs to the change as it was read then: any later correction drops it,
 * and the example and the test with it, until a person gives it again.
 */
export type WatchTopic = { question: string; connection: string };
/**
 * `approved`: the newest approved changes, which can still be corrected or withdrawn. `topic`: the question each speaks
 * to now, if any. `questions`: the ones a change can be given; absent while no library of reviewed examples is on, and
 * nothing asks for one then.
 */
export type WatchReviewQueue = { waiting: WatchReviewItem[]; approved: (WatchFinding & { host: string; brand: string; topic?: WatchTopic | null })[]; questions?: readonly string[] };
/** Every decision says why (3 to 1,000 characters): the reasons are what Blimp's reviews are later taught from. */
export type WatchFindingDecision = { id: string; decision: "approve" | "correct" | "dismiss"; reason: string; fact?: string; interpretation?: string | null; topic?: WatchTopic | null };
/** `findings`: one for each change when the check is approved; not read when it is rejected. */
export type WatchCheckDecision = { approve: boolean; reason: string; findings?: WatchFindingDecision[] };
export type WatchFindingChange = { withdraw?: boolean; fact?: string; interpretation?: string | null; topic?: WatchTopic | null; reason: string };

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
  /** Present and true only for an account in the Watch pilot while Watch is on: the app shows it the Watch menu entry and a store's Watch action. Every Watch page and route checks again. */
  watch?: boolean;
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
