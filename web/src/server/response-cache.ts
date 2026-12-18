// Public API answers kept in the server's memory.
//
// On Vercel the CDN kept /api/blocks and /api/sites for ten minutes
// (PUBLIC_CACHE's s-maxage), so a visitor almost never waited on the database.
// On AWS (ECS Express Mode, docs/AWS.md) nothing sits in front of the app:
// the load balancer caches nothing, so every wall page ran the full query,
// about two seconds warm and over ten cold. An ECS task is a long-running
// server, unlike a Vercel function, so it can keep answers itself.
//
// The same rule as the CDN had: fresh for ten minutes, then the old answer is
// served at once while a new one is built behind it, for up to a day. Identical
// requests that arrive while an answer is being built share it. Only answers
// every visitor gets alike go in here (no session, no personal filters).
//
// Held on globalThis: Next.js may load this module more than once (each route
// bundle, instrumentation), and they must all share one cache.
//
// What visitors see can change before an answer is ten minutes old: a capture
// approved in Incoming, a page taken down, a block hidden. The database counts
// those changes (content_changes, migration 0041) and every server reads the
// count every few seconds (server/content-version.ts). An answer built before
// the count moved is built again before it goes out; if that fails, the old one
// goes out rather than an error. Before this, an approval showed only when each
// cached answer happened to be rebuilt, and an old answer whose rebuilds kept
// failing could stay for a day: on 9 Dec 2026 Moon Juice's old review block,
// shopper names readable, stayed on its Blocks page after the new capture was
// approved, until a redeploy restarted the servers.
//
// Answers go out as plain JSON, and the Next.js server compresses them on the
// way out (gzip, for a browser that takes it: the Sites list's 2.2 MB of JSON
// becomes about 290 KB). Before Next.js 16.4.6 it compressed pages but not what
// a route handler returns, so this cache kept a Brotli and a gzip copy of each
// answer and sent them itself. It must not any more: since 16.4.5, a security
// release, Next.js drops the Content-Encoding header a route handler sets, and
// since 16.4.6 it compresses route handler answers itself, so a body compressed
// here reached the browser compressed twice and the wall could not read it.

const FRESH_MS = 10 * 60_000;
const STALE_MS = 24 * 60 * 60_000;
/** Roughly what the cached bodies may take, in characters; the least recently used go first. */
const BUDGET = 150_000_000;

/** `version`: the content count when the answer was built; null before this server first read it. */
type Entry = { at: number; body: string; headers: Record<string, string>; status: number; size: number; version: number | null };

type Pending = { version: number | null; entry: Promise<Entry> };

type Store = { entries: Map<string, Entry>; pending: Map<string, Pending>; size: number; version?: number | null };

declare global {
  var sectionaryResponses: Store | undefined;
}

const store = (): Store => (globalThis.sectionaryResponses ??= { entries: new Map(), pending: new Map(), size: 0, version: null });

/**
 * The database's count of changes to what visitors see (content_changes, migration 0041), as this server last read
 * it. true when it moved: every answer built before is out of date. The first reading only sets the count: answers
 * built before it (the warm-up's) are taken as current, as they were built moments ago.
 */
export function setContentVersion(version: number): boolean {
  const s = store();
  const was = s.version ?? null;
  if (was === version) return false;
  s.version = version;
  if (was !== null) return true;
  for (const entry of s.entries.values()) entry.version ??= version;
  return false;
}

/** The content count this server last read (setContentVersion), or null before the first reading. For caches kept outside this one. */
export const contentVersion = (): number | null => store().version ?? null;

/** A cache key for a request: its path and its query, in a fixed order so `?a=1&b=2` and `?b=2&a=1` share an entry. */
export function keyOf(url: URL): string {
  const params = [...url.searchParams].sort(([a], [b]) => a.localeCompare(b));
  return `${url.pathname}?${new URLSearchParams(params)}`;
}

function remember(s: Store, key: string, entry: Entry) {
  const old = s.entries.get(key);
  if (old) {
    s.size -= old.size;
    s.entries.delete(key);
  }
  s.entries.set(key, entry);
  s.size += entry.size;
  // A Map keeps insertion order, and every hit re-inserts, so the first key is the least recently used.
  for (const [k, e] of s.entries) {
    if (s.size <= BUDGET) break;
    s.entries.delete(k);
    s.size -= e.size;
  }
}

function build(s: Store, key: string, make: () => Promise<{ body: unknown; headers?: Record<string, string>; status?: number }>): Promise<Entry> {
  const version = s.version ?? null;
  // A build started before the content count moved would answer with what was there before: start another.
  let pending = s.pending.get(key);
  if (!pending || pending.version !== version) {
    const mine: Pending = {
      version,
      entry: make().then(({ body, headers = {}, status = 200 }) => {
        const text = JSON.stringify(body);
        const entry = { at: Date.now(), body: text, headers, status, size: text.length, version: version ?? s.version ?? null };
        remember(s, key, entry);
        return entry;
      }),
    };
    const settle = () => { if (s.pending.get(key) === mine) s.pending.delete(key); };
    mine.entry.then(settle, settle);
    s.pending.set(key, mine);
    pending = mine;
  }
  return pending.entry;
}

/**
 * A JSON response from the cache, or built by `make` and kept. `headers` go
 * on every response (the Cache-Control); `make` may add its own, which are
 * kept with the body. `x-cache` says which it was: hit, stale or miss.
 * A failed build is not kept, and its error reaches the caller, unless an
 * older answer is at hand: one made out of date by a content change goes out
 * again, marked stale, rather than an error.
 *
 * The body goes out plain, for the Next.js server to compress (see above).
 */
export async function cachedJson(
  key: string,
  headers: Record<string, string>,
  make: () => Promise<{ body: unknown; headers?: Record<string, string>; status?: number }>,
): Promise<Response> {
  const s = store();
  const hit = s.entries.get(key);
  const age = hit ? Date.now() - hit.at : Infinity;
  let entry: Entry;
  let state: "hit" | "stale" | "miss";
  if (hit && hit.version !== (s.version ?? null)) {
    // Built before what visitors see last changed: build it again now.
    try {
      entry = await build(s, key, make);
      state = "miss";
    } catch (error) {
      if (age >= FRESH_MS + STALE_MS) throw error;
      console.error("cache rebuild after a content change failed; serving the older answer", key, error);
      entry = hit;
      state = "stale";
    }
  } else if (hit && age < FRESH_MS + STALE_MS) {
    // Used: to the back of the queue, so it is the last to go.
    s.entries.delete(key);
    s.entries.set(key, hit);
    entry = hit;
    state = age < FRESH_MS ? "hit" : "stale";
    if (state === "stale") build(s, key, make).catch((error) => console.error("cache refresh failed", key, error));
  } else {
    entry = await build(s, key, make);
    state = "miss";
  }
  return new Response(entry.body, { status: entry.status, headers: { "content-type": "application/json", ...headers, ...entry.headers, "x-cache": state } });
}
