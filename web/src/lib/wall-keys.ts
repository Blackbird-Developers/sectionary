// What the wall of blocks reads from its address. The wall was the home page until 22 Dec 2026, so a link to the
// home address that carries one of these is an old link to the wall and goes to /blocks; any other link to the home
// address (a bare one, an ad's ?utm_source=, ?gclid=) is a visit to Blimp and goes to Sites (next.config.ts).
//
// No imports: next.config.ts reads this file before the app's aliases exist. server/wall-keys.test.ts fails when a
// filter is added to lib/filters.ts and not here.
export const WALL_KEYS = [
  "open", "info", "q", // the open block, its details panel, the search (wall.tsx, filters.ts SEARCH_KEY)
  "host", "page", "block", "vp", "platform", "theme", "app", "industry", "country", "video", "color", "ab", // lib/filters.ts FILTERS
  "account", // ?account=deleted, the line after "Delete my account" (account-deleted-notice.tsx)
] as const;
