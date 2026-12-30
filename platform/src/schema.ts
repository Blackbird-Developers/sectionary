import { sql } from "drizzle-orm";
import { bigint, boolean, check, customType, date, index, integer, jsonb, numeric, pgTable, primaryKey, real, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const vector = customType<{ data: number[] | null; driverData: string | null }>({
  dataType: () => "vector(1024)",
});
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const sites = pgTable("sites", {
  id: uuid("id").primaryKey().defaultRandom(), host: text("host").notNull(), origin: text("origin").notNull(),
  brand: text("brand"), title: text("title"), platform: text("platform"), builder: text("builder"),
  themeName: text("theme_name"), themeVersion: text("theme_version"), theme: jsonb("theme"),
  apps: text("apps").array().notNull().default([]), currency: text("currency"), locale: text("locale"),
  country: text("country"), industry: text("industry").notNull().default("other"), industryScore: real("industry_score").notNull().default(0),
  rank: integer("rank"), mentions: integer("mentions").notNull().default(0), sources: text("sources").array().notNull().default([]),
  validatedAt: timestamp("validated_at", { withTimezone: true }),
  // Store design profile (SEC-31, migration 0014), built by profile-sites from the latest captures' page_styles.
  designProfile: jsonb("design_profile"), designProfileAt: timestamp("design_profile_at", { withTimezone: true }),
  // The team's design rating (migration 0028), worked out from design_ratings by the app. Tiers 1 and 2 only ever change the order.
  designTier: integer("design_tier"), designStrengths: text("design_strengths").array().notNull().default([]),
  designRatedAt: timestamp("design_rated_at", { withTimezone: true }), designRaters: integer("design_raters").notNull().default(0),
  designSettle: boolean("design_settle").notNull().default(false), designCheckAgainAt: timestamp("design_check_again_at", { withTimezone: true }),
  designAnchor: boolean("design_anchor").notNull().default(false), ...timestamps,
}, (t) => [uniqueIndex("sites_host_uidx").on(t.host), index("sites_platform_idx").on(t.platform), index("sites_theme_idx").on(t.themeName), index("sites_industry_idx").on(t.industry), index("sites_country_idx").on(t.country), index("sites_rank_idx").on(t.rank), index("sites_apps_gin_idx").using("gin", t.apps)]);

export const pages = pgTable("pages", {
  id: uuid("id").primaryKey().defaultRandom(), siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  url: text("url").notNull(), type: text("type").notNull(), slug: text("slug").notNull(), title: text("title"),
  description: text("description"), canonical: text("canonical"), ogImage: text("og_image"), lang: text("lang"), h1: text("h1"),
  // The capture users see: the page's newest approved one, or null (migration 0026). Kept by a database trigger
  // (refresh_live_capture); nothing in the code writes it. No .references(): captures points back at pages.
  liveCaptureId: uuid("live_capture_id"),
  // The address as one page (migration 0045): no locale prefix, query string or trailing slash. Pages of a store with the same key
  // are one page under different addresses, and only the one with the newest approved capture has a live capture.
  matchKey: text("match_key").generatedAlwaysAs(sql`page_match_key(url)`), ...timestamps,
}, (t) => [uniqueIndex("pages_site_url_uidx").on(t.siteId, t.url), index("pages_site_idx").on(t.siteId), index("pages_type_idx").on(t.type), index("pages_match_idx").on(t.siteId, t.matchKey)]);

export const captures = pgTable("captures", {
  id: uuid("id").primaryKey().defaultRandom(), pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(), desktop: jsonb("desktop"), mobile: jsonb("mobile"),
  // Manifest pageStyles (SEC-31, migration 0014): { desktop?: PageStyles, mobile?: PageStyles }, null without --styles.
  pageStyles: jsonb("page_styles"),
  // Incoming approval (migration 0026): a capture waits as 'pending' until staff approve it; only 'approved' ones are ever shown.
  // Changed through set_capture_status() alone. importRun is the harvest run's label; incoming holds the manifest's
  // store and page facts until the capture goes live (apply_capture_facts).
  reviewStatus: text("review_status").notNull().default("pending"), reviewedBy: text("reviewed_by"), reviewedById: uuid("reviewed_by_id"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }), reviewNote: text("review_note"), reviewChecks: jsonb("review_checks").notNull().default([]),
  importRun: text("import_run"), incoming: jsonb("incoming"),
  // How the crawler made it (migration 0029): the manifest's `capture`, { crawler, commit, options }. Null before the crawler wrote it.
  settings: jsonb("settings"), ...timestamps,
}, (t) => [uniqueIndex("captures_page_time_uidx").on(t.pageId, t.capturedAt), index("captures_page_idx").on(t.pageId), index("captures_time_idx").on(t.capturedAt)]);

export const blocks = pgTable("blocks", {
  id: uuid("id").primaryKey().defaultRandom(), captureId: uuid("capture_id").notNull().references(() => captures.id, { onDelete: "cascade" }),
  ref: text("ref").notNull(), blockIndex: integer("block_index").notNull(), viewport: text("viewport").notNull(), typeHint: text("type_hint").notNull(),
  blockType: text("block_type"), tags: text("tags").array().notNull().default([]), parentType: text("parent_type"), tag: text("tag"),
  elementId: text("element_id"), classes: text("classes"), top: integer("top").notNull(), height: integer("height").notNull(), width: integer("width").notNull(),
  text: text("text").notNull(), textLength: integer("text_length").notNull(), headline: text("headline"), buttons: integer("buttons").notNull(),
  images: integer("images").notNull(), videos: integer("videos").notNull(), background: text("background").notNull(), imageKey: text("image_key"),
  thumbnailKey: text("thumbnail_key"), blurhash: text("blurhash"), imageWidth: integer("image_width"), imageHeight: integer("image_height"),
  // Ordered slices when the image was taller than WebP allows (migration 0005), else null.
  imageSlices: jsonb("image_slices"),
  aiDescription: text("ai_description"), aiResponse: jsonb("ai_response"), embedding: vector("embedding"),
  // Manifest style and outline (SEC-31, migration 0014), null without --styles.
  style: jsonb("style"), outline: jsonb("outline"),
  // Clips (migration 0015), null without --clips: what moves in the block, and its recording (BlockClip, url = the MP4).
  motionHint: text("motion_hint"), clip: jsonb("clip"),
  // search_tsv (generated, migration 0004) is left out: Drizzle never writes it and the API reads it in SQL.
  embeddingModel: text("embedding_model"), embeddingHash: text("embedding_hash"), embeddedAt: timestamp("embedded_at", { withTimezone: true }),
  // What the current tags were made from (migration 0006), so only new or changed blocks are tagged again.
  tagModel: text("tag_model"), tagInputHash: text("tag_input_hash"), taggedAt: timestamp("tagged_at", { withTimezone: true }),
  // Off the Blocks page, still on its store's page (migration 0019): wall_shown skips it. Set by npm run hide-blocks.
  wallHidden: boolean("wall_hidden").notNull().default(false), wallHiddenReason: text("wall_hidden_reason"),
  wallHiddenAt: timestamp("wall_hidden_at", { withTimezone: true }),
  // Whose block_type and tags these are (migration 0023): 'manual' once a reviewer corrected them, and then no tagger writes them again.
  tagSource: text("tag_source").notNull().default("ai"), tagLockedAt: timestamp("tag_locked_at", { withTimezone: true }),
  // How the block is arranged, next to its type (migration 0059, web/src/lib/layouts.ts). Null: nobody has said. Nothing reads or writes it while BLOCK_LAYOUT is not "on".
  layout: text("layout"),
  // A standout block, marked in the Rate design pile (migration 0028): first in its store's turns on the wall.
  staffPick: boolean("staff_pick").notNull().default(false), staffPickAt: timestamp("staff_pick_at", { withTimezone: true }), ...timestamps,
  // Also blocks_wall_idx and blocks_wall_id_idx, covering indexes for the wall's query: migrations 0017 and 0019 (Drizzle has no INCLUDE).
}, (t) => [uniqueIndex("blocks_capture_vp_index_uidx").on(t.captureId, t.viewport, t.blockIndex), index("blocks_capture_idx").on(t.captureId), index("blocks_viewport_idx").on(t.viewport), index("blocks_type_hint_idx").on(t.typeHint), index("blocks_block_type_idx").on(t.blockType), index("blocks_tags_gin_idx").using("gin", t.tags)]);

// A block's also types (migration 0058, web/src/server/also-types.ts): the other kinds of section a reviewer says it is, next to
// blocks.block_type. At most two, never the main type; the app holds that. Nothing reads or writes it while ALSO_TYPES is not "on".
export const blockAlsoTypes = pgTable("block_also_types", {
  blockId: uuid("block_id").notNull().references(() => blocks.id, { onDelete: "cascade" }), type: text("type").notNull(),
  position: smallint("position").notNull().default(0), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.blockId, t.type] }), index("block_also_types_type_idx").on(t.type)]);

export const taxonomy = pgTable("taxonomy", {
  id: uuid("id").primaryKey().defaultRandom(), kind: text("kind").notNull(), key: text("key").notNull(), label: text("label").notNull(), synonyms: text("synonyms").array().notNull().default([]), parentId: uuid("parent_id"), ...timestamps,
}, (t) => [uniqueIndex("taxonomy_kind_key_uidx").on(t.kind, t.key), index("taxonomy_kind_idx").on(t.kind), index("taxonomy_synonyms_gin_idx").using("gin", t.synonyms)]);

export const siteTech = pgTable("site_tech", {
  id: uuid("id").primaryKey().defaultRandom(), siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), name: text("name").notNull(), version: text("version"), metadata: jsonb("metadata").notNull().default({}), ...timestamps,
}, (t) => [uniqueIndex("site_tech_site_kind_name_uidx").on(t.siteId, t.kind, t.name), index("site_tech_site_idx").on(t.siteId), index("site_tech_kind_name_idx").on(t.kind, t.name)]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey(), email: text("email"), name: text("name"), avatarUrl: text("avatar_url"),
  // Plans and Paddle billing (0009, SEC-28).
  plan: text("plan").notNull().default("free"), planStatus: text("plan_status"), planSeats: integer("plan_seats").notNull().default(1),
  planRenewsAt: timestamp("plan_renews_at", { withTimezone: true }), planCancelAt: timestamp("plan_cancel_at", { withTimezone: true }),
  planEventAt: timestamp("plan_event_at", { withTimezone: true }), paddleCustomerId: text("paddle_customer_id"), paddleSubscriptionId: text("paddle_subscription_id"),
  lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }),
  // May review blocks (migration 22). Set by hand; checked on the server by every review route.
  isStaff: boolean("is_staff").notNull().default(false),
  // In the Competitor Watch pilot (migration 62). Set by hand; apart from isStaff.
  watchPilot: boolean("watch_pilot").notNull().default(false),
  // Following stores (migration 34): when the account last looked at its alerts, what it gets by email about the
  // stores it follows ('weekly', 'daily' or 'off') and when the last of those emails went out.
  alertsSeenAt: timestamp("alerts_seen_at", { withTimezone: true }), followEmail: text("follow_email").notNull().default("weekly"),
  followEmailAt: timestamp("follow_email_at", { withTimezone: true }), ...timestamps,
}, (t) => [uniqueIndex("users_email_uidx").on(sql`lower(${t.email})`), index("users_paddle_customer_idx").on(t.paddleCustomerId), index("users_paddle_subscription_idx").on(t.paddleSubscriptionId),
  check("users_follow_email_check", sql`${t.followEmail} IN ('weekly', 'daily', 'off')`)]);
// The stores an account follows (migration 34): alerts when one starts or ends an A/B test, and the weekly digest.
export const storeFollows = pgTable("store_follows", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.siteId] }), index("store_follows_site_idx").on(t.siteId)]);
export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), userAgent: text("user_agent"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(), lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)]);
export const paddleEvents = pgTable("paddle_events", {
  eventId: text("event_id").primaryKey(), eventType: text("event_type").notNull(), occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }), outcome: text("outcome").notNull(), payload: jsonb("payload").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("paddle_events_user_idx").on(t.userId)]);
// MCP API keys (SEC-31, migration 13): only the SHA-256 is stored; `prefix` tells keys apart on the account page.
export const apiKeys = pgTable("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  keyHash: text("key_hash").notNull(), prefix: text("prefix").notNull(), name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(), lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => [uniqueIndex("api_keys_hash_uidx").on(t.keyHash), index("api_keys_user_idx").on(t.userId)]);
export const blockViews = pgTable("block_views", {
  viewer: text("viewer").notNull(), day: date("day").notNull(), blockId: uuid("block_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.viewer, t.day, t.blockId] }), index("block_views_day_idx").on(t.day)]);
export const orgs = pgTable("orgs", { id: uuid("id").primaryKey().defaultRandom(), ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }), name: text("name").notNull(), slug: text("slug").notNull(), ...timestamps }, (t) => [uniqueIndex("orgs_slug_uidx").on(t.slug), index("orgs_owner_idx").on(t.ownerId)]);
// kind (migration 16): 'folder' (named, ordered, shareable) or 'library' (an account's one Saved list). An item is a block or a whole site (site_host), never both.
// Until auth (SEC-27) a board is owned by whoever holds its edit token (only the SHA-256 is stored); share_slug is the public read-only link, live while `shared`.
export const boards = pgTable("boards", { id: uuid("id").primaryKey().defaultRandom(), orgId: uuid("org_id").references(() => orgs.id, { onDelete: "cascade" }), createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }), name: text("name").notNull(), description: text("description"), shareSlug: text("share_slug").notNull(), shared: boolean("shared").notNull().default(false), editTokenHash: text("edit_token_hash"), ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }), kind: text("kind").notNull().default("folder"), ...timestamps }, (t) => [index("boards_org_idx").on(t.orgId), index("boards_owner_idx").on(t.ownerId), index("boards_owner_kind_idx").on(t.ownerId, t.kind), index("boards_created_by_idx").on(t.createdBy), uniqueIndex("boards_share_slug_uidx").on(t.shareSlug)]);
export const boardItems = pgTable("board_items", { id: uuid("id").primaryKey().defaultRandom(), boardId: uuid("board_id").notNull().references(() => boards.id, { onDelete: "cascade" }), blockId: uuid("block_id").references(() => blocks.id, { onDelete: "cascade" }), siteHost: text("site_host").references(() => sites.host, { onDelete: "cascade", onUpdate: "cascade" }), addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }), note: text("note"), position: integer("position").notNull().default(0), ...timestamps }, (t) => [uniqueIndex("board_items_board_block_uidx").on(t.boardId, t.blockId), uniqueIndex("board_items_board_site_uidx").on(t.boardId, t.siteHost), index("board_items_site_idx").on(t.siteHost), check("board_items_block_or_site", sql`num_nonnulls(${t.blockId}, ${t.siteHost}) = 1`), index("board_items_board_position_idx").on(t.boardId, t.position), index("board_items_block_idx").on(t.blockId), index("board_items_added_by_idx").on(t.addedBy)]);
// One row per deleted account (migration 40): keyed fingerprints of the address and Paddle customer, never the address.
export const accountDeletions = pgTable("account_deletions", {
  id: uuid("id").primaryKey().defaultRandom(), deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  emailFingerprint: text("email_fingerprint").notNull(), paddleCustomerFingerprint: text("paddle_customer_fingerprint"),
  byKind: text("by_kind").notNull(), byUserId: uuid("by_user_id").references(() => users.id, { onDelete: "set null" }),
}, (t) => [index("account_deletions_email_idx").on(t.emailFingerprint), index("account_deletions_customer_idx").on(t.paddleCustomerFingerprint),
  check("account_deletions_by_kind_check", sql`${t.byKind} IN ('self', 'staff')`),
  check("account_deletions_staff_named", sql`${t.byKind} = 'self' OR ${t.byUserId} IS NOT NULL`)]);
// The code that confirms deleting an account (migration 42): a keyed hash, 15 minutes, one use, five tries.
export const accountDeleteCodes = pgTable("account_delete_codes", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }), codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(), attempts: integer("attempts").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const takedownRequests = pgTable("takedown_requests", { id: uuid("id").primaryKey().defaultRandom(), requesterUserId: uuid("requester_user_id").references(() => users.id, { onDelete: "set null" }), email: text("email").notNull(), host: text("host").notNull(), reason: text("reason").notNull(), status: text("status").notNull().default("pending"), resolvedAt: timestamp("resolved_at", { withTimezone: true }), ...timestamps }, (t) => [index("takedown_user_idx").on(t.requesterUserId), index("takedown_host_idx").on(t.host), index("takedown_status_idx").on(t.status)]);
export const waitlist = pgTable("waitlist", { id: uuid("id").primaryKey().defaultRandom(), email: text("email").notNull(), source: text("source").notNull().default("landing"), referrer: text("referrer"), userAgent: text("user_agent"), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow() }, (t) => [uniqueIndex("waitlist_email_uidx").on(sql`lower(${t.email})`), index("waitlist_created_idx").on(t.createdAt)]);

export const captureDiffs = pgTable("capture_diffs", {
  id: uuid("id").primaryKey().defaultRandom(),
  pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
  fromCaptureId: uuid("from_capture_id").notNull().references(() => captures.id, { onDelete: "cascade" }),
  toCaptureId: uuid("to_capture_id").notNull().references(() => captures.id, { onDelete: "cascade" }),
  addedBlockCount: integer("added_block_count").notNull().default(0),
  removedBlockCount: integer("removed_block_count").notNull().default(0),
  changedBlockCount: integer("changed_block_count").notNull().default(0),
  summary: jsonb("summary").notNull().default({}), ...timestamps,
}, (t) => [index("capture_diffs_page_idx").on(t.pageId), index("capture_diffs_from_idx").on(t.fromCaptureId), index("capture_diffs_to_idx").on(t.toCaptureId)]);

// One review of a block by a person or an agent (migration 22): what is wrong, what to do, and what was done about it.
// capture_key ({ host, url, viewport, index, top, height, type }) outlives the block row, which a recapture replaces.
export const blockReviews = pgTable("block_reviews", {
  id: uuid("id").primaryKey().defaultRandom(), blockId: uuid("block_id").references(() => blocks.id, { onDelete: "set null" }),
  captureKey: jsonb("capture_key").notNull(), scope: text("scope").notNull().default("block"), parentId: uuid("parent_id"),
  // What the review is about (migration 0050): 'block', 'page' or 'site'. Left out, the database fills it from the scope (review_about).
  // A retake is always scope 'page'; asked because of one block it is about 'block'.
  about: text("about").notNull(),
  reviewerKind: text("reviewer_kind").notNull(), reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }), reviewerLabel: text("reviewer_label").notNull(),
  action: text("action").notNull(), issue: text("issue"), score: integer("score"), comment: text("comment"),
  proposedType: text("proposed_type"), proposedTags: text("proposed_tags").array(),
  // What the block had before a retag was applied (migration 0023), for undo.
  previousType: text("previous_type"), previousTags: text("previous_tags").array(), previousSource: text("previous_source"),
  // The also types a retag set or proposes, and what the block had before (migration 0058). Null: it did not touch them.
  proposedAlso: text("proposed_also").array(), previousAlso: text("previous_also").array(),
  // The layout a retag set or proposes ('none': it cleared it; null: it did not touch it), and what the block had before (migration 0059).
  proposedLayout: text("proposed_layout"), previousLayout: text("previous_layout"),
  status: text("status").notNull().default("open"), resolvedBy: text("resolved_by"), resolvedById: uuid("resolved_by_id").references(() => users.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }), resolutionNote: text("resolution_note"),
  checks: jsonb("checks").notNull().default([]), appliedBlocks: uuid("applied_blocks").array().notNull().default([]),
  // The parts of the block the reviewer marked (migration 0025): [{ x, y, w, h, element, issue, note }], boxes in fractions of the block's box.
  regions: jsonb("regions").notNull().default([]),
  // A page retake's outcome (migration 0029): 'worked' when the capture that answered it was approved, 'failed' when it was
  // rejected or retaken again; null until then. answer_capture_id is that capture.
  outcome: text("outcome"), answerCaptureId: uuid("answer_capture_id").references(() => captures.id, { onDelete: "set null" }),
  // A page retake's try at its page (migration 0030): 1, then 2 after one that did not work; null until npm run retakes plans it.
  // recipe is what that try told the crawler to do (CaptureRecipe, docs/CONTRACTS.md).
  attempt: smallint("attempt"), recipe: jsonb("recipe"), ...timestamps,
}, (t) => [index("block_reviews_status_idx").on(t.status, t.createdAt), index("block_reviews_block_idx").on(t.blockId), index("block_reviews_reviewer_idx").on(t.reviewerId, t.createdAt)]);

// How the crawler captures a store's pages, or one type of them (migration 0030): a recipe (CaptureRecipe, docs/CONTRACTS.md).
// source 'retake' (kept from a page retake that worked) or 'person' (npm run recipes -- --set). One per host and page type (null: every type).
export const captureRecipes = pgTable("capture_recipes", {
  id: uuid("id").primaryKey().defaultRandom(), host: text("host").notNull(), pageType: text("page_type"),
  recipe: jsonb("recipe").notNull(), source: text("source").notNull(), note: text("note"), madeBy: text("made_by").notNull(),
  fromReview: uuid("from_review").references(() => blockReviews.id, { onDelete: "set null" }), ...timestamps,
}, (t) => [uniqueIndex("capture_recipes_key_uidx").on(t.host, sql`coalesce(${t.pageType}, '')`)]);

// What a page is called (migration 0052): a person's name for it, or Claude's where its address and title say nothing
// (web/src/lib/page-names.ts). One per page as users see it (pages.match_key).
export const pageNames = pgTable("page_names", {
  siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }), matchKey: text("match_key").notNull(),
  name: text("name").notNull(), source: text("source").notNull(), was: text("was"), wasSource: text("was_source"),
  setBy: text("set_by").notNull(), setById: uuid("set_by_id"), ...timestamps,
}, (t) => [primaryKey({ columns: [t.siteId, t.matchKey] }), index("page_names_person_idx").on(t.updatedAt.desc()).where(sql`source = 'person'`)]);

// The review learner's runs and lessons (migration 0024). One daily row per day; the newest 'done' row's lessons are the current ones.
export const learnerRuns = pgTable("learner_runs", {
  id: uuid("id").primaryKey().defaultRandom(), day: date("day").notNull().default(sql`(now() AT TIME ZONE 'UTC')::date`),
  trigger: text("trigger").notNull(), status: text("status").notNull().default("running"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(), finishedAt: timestamp("finished_at", { withTimezone: true }),
  decisionsRead: integer("decisions_read").notNull().default(0), model: text("model"), usd: numeric("usd", { precision: 10, scale: 4 }).notNull().default("0"),
  message: text("message"), lessons: jsonb("lessons"),
}, (t) => [uniqueIndex("learner_runs_daily_uidx").on(t.day).where(sql`trigger = 'daily'`), index("learner_runs_done_idx").on(t.finishedAt).where(sql`status = 'done'`)]);

// One review of a whole site (migration 0025): a flag while verdict is null, then whether the site is of value or what is wrong with it.
// A verdict is a record only; the two actions (hide from the wall, retake) are written as block_reviews rows.
export const siteReviews = pgTable("site_reviews", {
  id: uuid("id").primaryKey().defaultRandom(), siteId: uuid("site_id").references(() => sites.id, { onDelete: "set null" }), host: text("host").notNull(),
  // Null for the whole site; set, the review is about that one page of it.
  pageUrl: text("page_url"),
  reviewerKind: text("reviewer_kind").notNull(), reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }), reviewerLabel: text("reviewer_label").notNull(),
  verdict: text("verdict"), issue: text("issue"), comment: text("comment"),
  // 'hide' (every block off the wall) or 'retake' (every page to the crawler), and the block_reviews rows it wrote, for undo.
  action: text("action"), madeReviews: uuid("made_reviews").array().notNull().default([]),
  status: text("status").notNull().default("open"), resolvedBy: text("resolved_by"), resolvedById: uuid("resolved_by_id").references(() => users.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }), resolutionNote: text("resolution_note"), ...timestamps,
}, (t) => [index("site_reviews_status_idx").on(t.status, t.createdAt), index("site_reviews_site_idx").on(t.siteId, t.createdAt), index("site_reviews_reviewer_idx").on(t.reviewerId, t.createdAt)]);

// The team's design ratings (migration 0028): a person's tier for a store, an agent's suggestion, or a block marked a staff pick. Never deleted.
export const designRatings = pgTable("design_ratings", {
  id: uuid("id").primaryKey().defaultRandom(), subject: text("subject").notNull(),
  siteId: uuid("site_id").references(() => sites.id, { onDelete: "set null" }), blockId: uuid("block_id").references(() => blocks.id, { onDelete: "set null" }),
  host: text("host").notNull(), kind: text("kind").notNull().default("rating"),
  reviewerKind: text("reviewer_kind").notNull(), reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }), reviewerLabel: text("reviewer_label").notNull(),
  tier: integer("tier"), strengths: text("strengths").array().notNull().default([]), weaknesses: text("weaknesses").array().notNull().default([]), note: text("note"),
  captureIds: uuid("capture_ids").array().notNull().default([]), settles: boolean("settles").notNull().default(false),
  status: text("status").notNull().default("active"), ...timestamps,
}, (t) => [index("design_ratings_site_idx").on(t.siteId, t.createdAt), index("design_ratings_reviewer_idx").on(t.reviewerId, t.createdAt)]);

// A/B test tracking, the recording step (migration 0033): what the daily tests pass found on each store, and the experiments and
// variations worked out from it by npm run ab-import. Shown nowhere yet; the web app's role reads no row and never ab_observations.config.
export const abObservations = pgTable("ab_observations", {
  id: uuid("id").primaryKey().defaultRandom(), siteId: uuid("site_id").references(() => sites.id, { onDelete: "cascade" }), host: text("host").notNull(),
  observedAt: timestamp("observed_at", { withTimezone: true }).notNull(), run: text("run"),
  // 'ok' | 'unreadable' | 'no-tool' | 'refused' | 'error'
  status: text("status").notNull(), reason: text("reason"), pageUrl: text("page_url"), toolsSeen: text("tools_seen").array().notNull().default([]),
  tool: text("tool"), build: text("build"), configHash: text("config_hash"),
  // Secrets removed by the reader; kept only when it differs from the store's previous configuration.
  config: jsonb("config"), liveCount: integer("live_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("ab_observations_host_time_uidx").on(t.host, t.observedAt), index("ab_observations_site_idx").on(t.siteId, t.observedAt), index("ab_observations_time_idx").on(t.observedAt)]);
export const abExperiments = pgTable("ab_experiments", {
  id: uuid("id").primaryKey().defaultRandom(), siteId: uuid("site_id").references(() => sites.id, { onDelete: "cascade" }), host: text("host").notNull(),
  tool: text("tool").notNull(), toolId: text("tool_id").notNull(), name: text("name"), exclusionGroup: text("exclusion_group"),
  // 'content' | 'price' | 'shipping' | 'offer' | 'redirect' | 'theme' | 'unknown'; price, shipping and offer tests are never shown.
  type: text("type").notNull().default("unknown"), toolType: text("tool_type"),
  pages: jsonb("pages").notNull().default([]), audience: jsonb("audience").notNull().default({}),
  // 'live' | 'preview' | 'ended' | 'paused-or-unknown'
  status: text("status").notNull(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }), lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  // Live for shoppers, not in preview: no screen shows a test without it (the view ab_tests_shown, not mirrored here).
  firstLiveAt: timestamp("first_live_at", { withTimezone: true }),
  firstNotedAt: timestamp("first_noted_at", { withTimezone: true }).notNull(), lastNotedAt: timestamp("last_noted_at", { withTimezone: true }).notNull(),
  misses: integer("misses").notNull().default(0), endedAt: timestamp("ended_at", { withTimezone: true }), ...timestamps,
}, (t) => [uniqueIndex("ab_experiments_tool_id_uidx").on(t.host, t.tool, t.toolId), index("ab_experiments_site_idx").on(t.siteId, t.status), index("ab_experiments_status_idx").on(t.status, t.type)]);
export const abVariations = pgTable("ab_variations", {
  id: uuid("id").primaryKey().defaultRandom(), experimentId: uuid("experiment_id").notNull().references(() => abExperiments.id, { onDelete: "cascade" }),
  toolId: text("tool_id").notNull(), name: text("name").notNull(), control: boolean("control").notNull().default(false), share: real("share"),
  changes: jsonb("changes").notNull().default([]),
  // What the version does, in plain words (migration 0037): written by ab-describe, never by the importer.
  described: jsonb("described"),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(), lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(), ...timestamps,
}, (t) => [uniqueIndex("ab_variations_experiment_tool_id_uidx").on(t.experimentId, t.toolId)]);

// Pictures of each version of a test, made by the crawler in its own browser (src/ab-versions.ts); the importer writes
// them from the manifest's abVersions. The web app reads them only through the view ab_version_shots_shown (migration 0033).
export const abVersionShots = pgTable("ab_version_shots", {
  id: uuid("id").primaryKey().defaultRandom(), blockId: uuid("block_id").notNull().references(() => blocks.id, { onDelete: "cascade" }),
  host: text("host").notNull(), tool: text("tool").notNull(), experimentToolId: text("experiment_tool_id").notNull(), variationToolId: text("variation_tool_id").notNull(),
  captured: boolean("captured").notNull().default(false),
  imageKey: text("image_key").notNull(), thumbnailKey: text("thumbnail_key"), imageWidth: integer("image_width"), imageHeight: integer("image_height"), blurhash: text("blurhash"),
  text: text("text"), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ab_version_shots_uidx").on(t.blockId, t.tool, t.experimentToolId, t.variationToolId),
  index("ab_version_shots_test_idx").on(t.host, t.tool, t.experimentToolId),
]);

// A person's answer about one live test at /review/ab (migration 0043): can it be pictured, where, or why not. The newest
// answer not taken back (undone_at) is the test's answer. The web app reads the tests through the view ab_tests_review.
export const abTestReviews = pgTable("ab_test_reviews", {
  id: uuid("id").primaryKey().defaultRandom(), experimentId: uuid("experiment_id").references(() => abExperiments.id, { onDelete: "set null" }),
  host: text("host").notNull(), tool: text("tool").notNull(), experimentToolId: text("experiment_tool_id").notNull(),
  // 'can' | 'cannot' | 'later'; reason (only for 'cannot'): 'no-change' | 'cart-or-checkout' | 'login' | 'other'
  verdict: text("verdict").notNull(), reason: text("reason"), pageUrl: text("page_url"), note: text("note"),
  reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }), reviewerLabel: text("reviewer_label").notNull(),
  undoneAt: timestamp("undone_at", { withTimezone: true }), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Migration 0049: the part the reviewer clicked (web/src/lib/ab-review.ts AbPart) and their pictures (ab_review_pictures ids), with 'can' only.
  part: jsonb("part"), pictures: uuid("pictures").array().notNull().default([]),
  // Migration 0051: left for later since then, with 'can' only: it starts with Start all, or at the next 02:00 UTC.
  laterAt: timestamp("later_at", { withTimezone: true }),
}, (t) => [index("ab_test_reviews_experiment_idx").on(t.experimentId, t.createdAt), index("ab_test_reviews_test_idx").on(t.host, t.tool, t.experimentToolId), index("ab_test_reviews_later_idx").on(t.laterAt).where(sql`later_at IS NOT NULL`)]);

// A reviewer's picture of one version of a test (migration 0049), in the private bucket of review pictures.
export const abReviewPictures = pgTable("ab_review_pictures", {
  id: uuid("id").primaryKey().defaultRandom(), experimentId: uuid("experiment_id").references(() => abExperiments.id, { onDelete: "cascade" }),
  host: text("host").notNull(), experimentToolId: text("experiment_tool_id").notNull(), variationToolId: text("variation_tool_id").notNull(),
  s3Key: text("s3_key").notNull().unique(), contentType: text("content_type").notNull(), bytes: integer("bytes").notNull(),
  width: integer("width"), height: integer("height"),
  uploaderId: uuid("uploader_id").references(() => users.id, { onDelete: "set null" }), uploaderLabel: text("uploader_label").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("ab_review_pictures_experiment_idx").on(t.experimentId, t.createdAt)]);

// How each crawler run went for an answer (migration 0049), kept by `npm run ab-outcomes` from the capture's ledger.
export const abAnswerRuns = pgTable("ab_answer_runs", {
  id: uuid("id").primaryKey().defaultRandom(), reviewId: uuid("review_id").notNull().references(() => abTestReviews.id, { onDelete: "cascade" }),
  at: timestamp("at", { withTimezone: true }).notNull(), day: date("day").notNull(), url: text("url"),
  // 'pictured' | 'partly' | 'not-pictured' | 'skipped'; checked: Claude's look, 'match' | 'no-match'
  outcome: text("outcome").notNull(), pictures: integer("pictures").notNull().default(0), reason: text("reason"), checked: text("checked"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("ab_answer_runs_review_id_at_key").on(t.reviewId, t.at)]);

// A/B pictures now or later (migration 0051): a run in AWS (the sectionary-crawler task, command ab-run), one unfinished at a
// time, and a job per "Can picture" answer on its way, as retakeRuns and retakeJobs below.
export const abPictureRuns = pgTable("ab_picture_runs", {
  id: uuid("id").primaryKey().defaultRandom(), status: text("status").notNull().default("starting"), taskArn: text("task_arn"), note: text("note"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(), heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [uniqueIndex("ab_picture_runs_live_uidx").on(sql`(${t.finishedAt} IS NULL)`).where(sql`finished_at IS NULL`)]);

export const abPictureJobs = pgTable("ab_picture_jobs", {
  id: uuid("id").primaryKey().defaultRandom(), reviewId: uuid("review_id").notNull().references(() => abTestReviews.id, { onDelete: "cascade" }),
  runId: uuid("run_id").references(() => abPictureRuns.id, { onDelete: "set null" }),
  // 'queued', 'starting', 'capturing', 'uploading', 'importing', then 'done' (the answer's newest ab_answer_runs row says how it went) or 'failed' (note says why).
  state: text("state").notNull().default("queued"), note: text("note"), requestedById: uuid("requested_by_id").references(() => users.id, { onDelete: "set null" }),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(), startedAt: timestamp("started_at", { withTimezone: true }),
  etaAt: timestamp("eta_at", { withTimezone: true }), finishedAt: timestamp("finished_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ab_picture_jobs_active_uidx").on(t.reviewId).where(sql`state NOT IN ('done', 'failed')`),
  index("ab_picture_jobs_queued_idx").on(t.requestedAt).where(sql`state = 'queued'`), index("ab_picture_jobs_review_idx").on(t.reviewId, t.requestedAt),
]);

// What is typical per industry ('all' for every one), page type and viewport (SEC-31, migration 0014). Written by `npm run benchmarks`; served only when n >= 10.
export const benchmarks = pgTable("benchmarks", {
  industry: text("industry").notNull(), pageType: text("page_type").notNull(), viewport: text("viewport").notNull(), metric: text("metric").notNull(),
  n: integer("n").notNull(), p25: real("p25"), p50: real("p50"), p75: real("p75"), shares: jsonb("shares"),
  computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.industry, t.pageType, t.viewport, t.metric] })]);

// Instant retakes (migration 0035): a run in AWS (the sectionary-crawler task, command retake-run), one unfinished at a time,
// and a job per page retake on its way, queued when a retake opens and done once its new capture is imported.
export const retakeRuns = pgTable("retake_runs", {
  id: uuid("id").primaryKey().defaultRandom(), status: text("status").notNull().default("starting"), taskArn: text("task_arn"), note: text("note"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(), heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [uniqueIndex("retake_runs_live_uidx").on(sql`(${t.finishedAt} IS NULL)`).where(sql`finished_at IS NULL`)]);

export const retakeJobs = pgTable("retake_jobs", {
  id: uuid("id").primaryKey().defaultRandom(), host: text("host").notNull(), url: text("url").notNull(),
  reviewId: uuid("review_id").references(() => blockReviews.id, { onDelete: "set null" }), requestedById: uuid("requested_by_id").references(() => users.id, { onDelete: "set null" }),
  // 'queued', 'starting', 'capturing', 'uploading', 'importing', then 'done' (captureId waits in Incoming) or 'failed' (note says why).
  state: text("state").notNull().default("queued"), runId: uuid("run_id").references(() => retakeRuns.id, { onDelete: "set null" }),
  attempt: smallint("attempt"), recipe: text("recipe"), note: text("note"), captureId: uuid("capture_id").references(() => captures.id, { onDelete: "set null" }),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(), startedAt: timestamp("started_at", { withTimezone: true }),
  etaAt: timestamp("eta_at", { withTimezone: true }), finishedAt: timestamp("finished_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("retake_jobs_active_uidx").on(t.host, t.url).where(sql`state NOT IN ('done', 'failed')`),
  index("retake_jobs_queued_idx").on(t.requestedAt).where(sql`state = 'queued'`), index("retake_jobs_updated_idx").on(t.updatedAt),
]);

// My day, the review team's daily list (migration 0056, web/src/server/review-day-store.ts). Nothing reads or writes these while REVIEW_DAY is not "on".
export const reviewPeople = pgTable("review_people", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }), active: boolean("active").notNull().default(true),
  canSites: boolean("can_sites").notNull().default(false), canDesign: boolean("can_design").notNull().default(false), canSettle: boolean("can_settle").notNull().default(false),
  seesTeam: boolean("sees_team").notNull().default(false), storesADay: smallint("stores_a_day").notNull().default(2), boardMember: text("board_member"),
});
export const reviewTasks = pgTable("review_tasks", {
  id: uuid("id").primaryKey().defaultRandom(), userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  // 'site' | 'design' | 'second' | 'settle'; status 'open' | 'blocked' | 'done' | 'replaced'.
  kind: text("kind").notNull(), siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  workDate: date("work_date").notNull(), firstDate: date("first_date").notNull(), status: text("status").notNull().default("open"), note: text("note"),
  evidence: text("evidence"), decisionId: uuid("decision_id"), doneAt: timestamp("done_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("review_tasks_one_open_idx").on(t.siteId, t.kind).where(sql`status IN ('open', 'blocked')`),
  uniqueIndex("review_tasks_decision_idx").on(t.decisionId).where(sql`status = 'done'`), index("review_tasks_day_idx").on(t.userId, t.workDate)]);
export const reviewTaskEvents = pgTable("review_task_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(), taskId: uuid("task_id").notNull().references(() => reviewTasks.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }), event: text("event").notNull(), detail: text("detail"),
  at: timestamp("at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (t) => [index("review_task_events_task_idx").on(t.taskId, t.id)]);
export const reviewTime = pgTable("review_time", {
  id: uuid("id").primaryKey().defaultRandom(), taskId: uuid("task_id").notNull().references(() => reviewTasks.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(), endedAt: timestamp("ended_at", { withTimezone: true }),
}, (t) => [uniqueIndex("review_time_one_running_idx").on(t.userId).where(sql`ended_at IS NULL`), index("review_time_task_idx").on(t.taskId), index("review_time_started_idx").on(t.startedAt)]);
export const reviewDaySync = pgTable("review_day_sync", {
  id: uuid("id").primaryKey().defaultRandom(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), workDate: date("work_date").notNull(),
  version: integer("version").notNull().default(1), sentVersion: integer("sent_version").notNull().default(0), boardRef: text("board_ref"),
  attempts: smallint("attempts").notNull().default(0), nextTryAt: timestamp("next_try_at", { withTimezone: true }).notNull().defaultNow(),
  problem: text("problem"), sentAt: timestamp("sent_at", { withTimezone: true }),
}, (t) => [uniqueIndex("review_day_sync_user_id_work_date_key").on(t.userId, t.workDate)]);
// Competitor Watch (migration 60). Shared: profiles, checks, findings, reviews. Private to one account: selections, issues, feedback.
export const watchProfiles = pgTable("watch_profiles", {
  id: uuid("id").primaryKey().defaultRandom(), siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  pageUrl: text("page_url").notNull(), market: text("market").notNull(), viewport: text("viewport").notNull().default("desktop"),
  settingsVersion: integer("settings_version").notNull().default(1), status: text("status").notNull().default("new"), funded: boolean("funded").notNull().default(false),
  // The last approved check. No .references(): checks point back at profiles.
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }), lastCheckId: uuid("last_check_id"), ...timestamps,
}, (t) => [uniqueIndex("watch_profiles_site_id_page_url_market_viewport_settings_versi_key").on(t.siteId, t.pageUrl, t.market, t.viewport, t.settingsVersion)]);

export const watchChecks = pgTable("watch_checks", {
  id: uuid("id").primaryKey().defaultRandom(), profileId: uuid("profile_id").notNull().references(() => watchProfiles.id, { onDelete: "cascade" }),
  week: date("week").notNull(), state: text("state").notNull().default("queued"), attempts: smallint("attempts").notNull().default(0),
  notBefore: timestamp("not_before", { withTimezone: true }).notNull().defaultNow(), leaseUntil: timestamp("lease_until", { withTimezone: true }), leaseId: uuid("lease_id"),
  problem: text("problem"), outcome: text("outcome"), observation: jsonb("observation"), observedAt: timestamp("observed_at", { withTimezone: true }),
  previousId: uuid("previous_id"), shotKey: text("shot_key"), shotWidth: integer("shot_width"), shotHeight: integer("shot_height"), ...timestamps,
}, (t) => [uniqueIndex("watch_checks_profile_id_week_key").on(t.profileId, t.week), index("watch_checks_open_idx").on(t.notBefore).where(sql`state IN ('queued', 'running')`),
  index("watch_checks_review_idx").on(t.createdAt).where(sql`state = 'in-review'`)]);

export const watchFindings = pgTable("watch_findings", {
  id: uuid("id").primaryKey().defaultRandom(), checkId: uuid("check_id").notNull().references(() => watchChecks.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(), kind: text("kind").notNull(), beforeText: text("before_text"), afterText: text("after_text"), fact: text("fact").notNull(),
  interpretation: text("interpretation"), draftedBy: text("drafted_by").notNull().default("rules"), state: text("state").notNull().default("draft"),
  correctedAt: timestamp("corrected_at", { withTimezone: true }), beforeSection: smallint("before_section"), afterSection: smallint("after_section"), ...timestamps,
}, (t) => [uniqueIndex("watch_findings_check_id_event_key_key").on(t.checkId, t.eventKey)]);

export const watchReviews = pgTable("watch_reviews", {
  id: uuid("id").primaryKey().defaultRandom(), checkId: uuid("check_id").notNull().references(() => watchChecks.id, { onDelete: "cascade" }),
  findingId: uuid("finding_id").references(() => watchFindings.id, { onDelete: "cascade" }), decision: text("decision").notNull(), reason: text("reason").notNull(),
  was: jsonb("was"), became: jsonb("became"), reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("watch_reviews_check_idx").on(t.checkId)]);

export const watchSelections = pgTable("watch_selections", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), profileId: uuid("profile_id").notNull().references(() => watchProfiles.id, { onDelete: "cascade" }),
  goal: text("goal").notNull(), active: boolean("active").notNull().default(true), startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.userId, t.profileId] }), index("watch_selections_profile_idx").on(t.profileId).where(sql`active`)]);

// Who was admitted to the weekly check, paused and resumed, and why (migration 65). It names no customer; closed to the web app.
export const watchAdmissions = pgTable("watch_admissions", {
  id: uuid("id").primaryKey().defaultRandom(), profileId: uuid("profile_id").references(() => watchProfiles.id, { onDelete: "set null" }),
  host: text("host").notNull(), pageUrl: text("page_url").notNull(), market: text("market").notNull(), viewport: text("viewport").notNull(), settingsVersion: integer("settings_version").notNull(),
  action: text("action").notNull(), outcome: text("outcome").notNull(), reason: text("reason"), cap: integer("cap"), taken: integer("taken"), source: text("source").notNull().default("staff"),
  byUser: uuid("by_user").references(() => users.id, { onDelete: "set null" }), createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (t) => [index("watch_admissions_profile_idx").on(t.profileId, t.createdAt), index("watch_admissions_host_idx").on(t.host, t.createdAt)]);

// Stores that were asked for (migration 66). A candidate is shared and names no account; a request is private to its account.
export const watchCandidates = pgTable("watch_candidates", {
  id: uuid("id").primaryKey().defaultRandom(), host: text("host").notNull(), path: text("path").notNull().default("/"), market: text("market").notNull(),
  viewport: text("viewport").notNull().default("desktop"), settingsVersion: integer("settings_version").notNull().default(1), state: text("state").notNull().default("waiting"),
  hold: text("hold"), lookedAt: timestamp("looked_at", { withTimezone: true }), profileId: uuid("profile_id").references(() => watchProfiles.id, { onDelete: "set null" }),
  customerReason: text("customer_reason"), staffNote: text("staff_note"), decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at", { withTimezone: true }), publishedAt: timestamp("published_at", { withTimezone: true }), ...timestamps,
}, (t) => [uniqueIndex("watch_candidates_host_path_market_viewport_settings_version_key").on(t.host, t.path, t.market, t.viewport, t.settingsVersion),
  index("watch_candidates_open_idx").on(t.createdAt).where(sql`state IN ('waiting', 'admitted')`), index("watch_candidates_profile_idx").on(t.profileId).where(sql`profile_id IS NOT NULL`)]);

export const watchRequests = pgTable("watch_requests", {
  id: uuid("id").primaryKey().defaultRandom(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  candidateId: uuid("candidate_id").notNull().references(() => watchCandidates.id, { onDelete: "cascade" }), typed: text("typed").notNull(), goal: text("goal").notNull(),
  state: text("state").notNull().default("requested"), declineReason: text("decline_reason"), decidedAt: timestamp("decided_at", { withTimezone: true }),
  // "index" or "monitor": whether the library had the store when it was asked for (migration 67).
  kind: text("kind").notNull().default("index"), ...timestamps,
}, (t) => [uniqueIndex("watch_requests_open_key").on(t.userId, t.candidateId).where(sql`state = 'requested'`), index("watch_requests_user_idx").on(t.userId, t.createdAt),
  index("watch_requests_candidate_idx").on(t.candidateId).where(sql`state = 'requested'`)]);

// The block list as the database has it (migration 67): a copy of config/blocklist.txt and config/own-sites.txt, for the web app to read.
export const watchBlockedHosts = pgTable("watch_blocked_hosts", {
  host: text("host").primaryKey(), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Reviewed examples and the stores' categories (migration 71): loaded by hand, read by the web app, never in the repository.
export const watchExamples = pgTable("watch_examples", {
  id: text("id").primaryKey(), example: jsonb("example").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export const watchStoreCategories = pgTable("watch_store_categories", {
  host: text("host").primaryKey(), category: text("category").notNull(), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// The weekly cutoff (migration 63): every stretch a store was watched, and each week's frozen list. Private to the account.
export const watchSelectionSpans = pgTable("watch_selection_spans", {
  id: uuid("id").primaryKey().defaultRandom(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  profileId: uuid("profile_id").notNull().references(() => watchProfiles.id, { onDelete: "cascade" }), goal: text("goal").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(), endedAt: timestamp("ended_at", { withTimezone: true }),
  watchedSince: timestamp("watched_since", { withTimezone: true }).notNull(),
}, (t) => [uniqueIndex("watch_selection_spans_open_key").on(t.userId, t.profileId).where(sql`ended_at IS NULL`), index("watch_selection_spans_user_idx").on(t.userId, t.startedAt),
  index("watch_selection_spans_profile_idx").on(t.profileId)]);

export const watchWeeks = pgTable("watch_weeks", {
  week: date("week").primaryKey(), cutoffAt: timestamp("cutoff_at", { withTimezone: true }).notNull(), frozenAt: timestamp("frozen_at", { withTimezone: true }).notNull().defaultNow(),
  accounts: integer("accounts").notNull().default(0), stores: integer("stores").notNull().default(0),
});

export const watchWeekSelections = pgTable("watch_week_selections", {
  week: date("week").notNull().references(() => watchWeeks.week, { onDelete: "cascade" }), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  profileId: uuid("profile_id").notNull().references(() => watchProfiles.id, { onDelete: "cascade" }), goal: text("goal").notNull(), position: smallint("position").notNull(),
}, (t) => [primaryKey({ columns: [t.week, t.userId, t.profileId] }), index("watch_week_selections_user_idx").on(t.userId), index("watch_week_selections_profile_idx").on(t.profileId)]);

export const watchIssues = pgTable("watch_issues", {
  id: uuid("id").primaryKey().defaultRandom(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), week: date("week").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("watch_issues_user_id_week_key").on(t.userId, t.week)]);

export const watchIssueStores = pgTable("watch_issue_stores", {
  issueId: uuid("issue_id").notNull().references(() => watchIssues.id, { onDelete: "cascade" }), profileId: uuid("profile_id").notNull().references(() => watchProfiles.id, { onDelete: "cascade" }),
  goal: text("goal").notNull(), position: smallint("position").notNull(),
}, (t) => [primaryKey({ columns: [t.issueId, t.profileId] }), index("watch_issue_stores_profile_idx").on(t.profileId)]);

export const watchFeedback = pgTable("watch_feedback", {
  issueId: uuid("issue_id").notNull().references(() => watchIssues.id, { onDelete: "cascade" }), findingId: uuid("finding_id").notNull().references(() => watchFindings.id, { onDelete: "cascade" }),
  answer: text("answer").notNull(), note: text("note"), ...timestamps,
}, (t) => [primaryKey({ columns: [t.issueId, t.findingId] })]);
