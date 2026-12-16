import { AsyncLocalStorage } from "node:async_hooks";
import postgres from "postgres";
import { watchContent } from "./content-version.ts";

type Pool = ReturnType<typeof postgres>;

declare global {
  var sectionarySql: Pool | undefined;
  var sectionaryAuthSql: Pool | undefined;
  var sectionaryRequestSignal: AsyncLocalStorage<AbortSignal> | undefined;
}

function databaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  return url;
}

const openPool = (url: string, max: number) =>
  postgres(url, { max, prepare: false, idle_timeout: 20, connect_timeout: 10, ...(needsTls(url) && { ssl: "require" as const }) });

/**
 * Connections per server: four here and one for sign-in, five in all (8 Dec 2026).
 *
 * DATABASE_URL is Supabase's session pooler (port 5432), which lets one login
 * hold at most 15 connections at once (the pool size, Supabase → Database →
 * Connection pooling), and the site runs on up to three servers: 3 × 5 = 15.
 * These are ceilings: postgres.js opens a connection only when a query needs
 * one and closes it after 20 s idle, so a server usually holds one or two.
 * Raise them only with the pool size, or a busy moment answers "max clients
 * reached" instead of waiting its turn.
 *
 * The transaction pooler (port 6543) has no such limit, but connections wedged
 * on it: the database waiting minutes for the rest of a query the app had
 * already sent (limited(), below). 13 Nov 2026's stuck pool looks like the same.
 */
export function database() {
  const url = databaseUrl();
  // DATABASE_POOL_MAX=1 for a local PGlite (platform/src/local-db.ts), which mixes up statements from parallel connections.
  const max = Number(process.env.DATABASE_POOL_MAX) || 4;
  if (globalThis.sectionarySql) return globalThis.sectionarySql;
  globalThis.sectionarySql = openPool(url, max);
  // Cached answers go out of date when an approval or a takedown changes what visitors see (server/content-version.ts).
  watchContent(globalThis.sectionarySql);
  return globalThis.sectionarySql;
}

/**
 * Sign-in and account checks, on a connection of their own (8 Dec 2026).
 *
 * Every page asks /api/account, and every signed-in page looks up its session.
 * On database()'s connections those waited behind whatever held them: moving
 * quickly between tabs on a cold cache started five slow block lists, and the
 * account looked signed out for a minute or more until they finished. The
 * queries here are small and quick, so one connection is enough, and no block
 * list can take it.
 */
export function authDatabase() {
  // A local PGlite takes one connection in all (see database()).
  if (Number(process.env.DATABASE_POOL_MAX) === 1) return database();
  const url = databaseUrl();
  return globalThis.sectionaryAuthSql ??= openPool(url, Number(process.env.DATABASE_AUTH_POOL_MAX) || 1);
}

/**
 * Drops the pools: their connections close at once and every query still on
 * or waiting for one fails (CONNECTION_DESTROYED), so the requests behind them
 * answer 503 instead of hanging. The next database() opens a fresh pool.
 * Only for a pool that is stuck, never for one that is busy: the health check
 * tells the two apart (server/pool-health.ts). The sign-in pool goes too: a
 * stuck pool means a broken way to the database, which it shares.
 */
export function resetDatabase() {
  for (const key of ["sectionarySql", "sectionaryAuthSql"] as const) {
    const old = globalThis[key];
    globalThis[key] = undefined;
    if (old) void old.end({ timeout: 0 }).catch(() => {});
  }
}

/**
 * The longest a heavy read may take, its wait for a connection included
 * (8 Dec 2026). Alone, a block list or its facet counts takes the database one
 * or two seconds; five at once took 20 to 90 s each and held every connection
 * all that time. Past this the answer has no reader anyway (CloudFront gives
 * up on the server at 30 s), so the read is cancelled and its connection
 * freed for the next.
 */
export const READ_LIMIT_MS = 20_000;

/** How long a cancelled read has to stop before limited() gives up on it anyway. */
export const CANCEL_GRACE_MS = 3_000;

/** A read that limited() stopped: the browser left (`gone`), or it ran past its limit (`slow`). */
export class ReadStopped extends Error {
  readonly why: "gone" | "slow";
  constructor(why: "gone" | "slow", ms = READ_LIMIT_MS) {
    super(why === "gone" ? "The browser left before the database answered" : `The database took over ${Math.round(ms / 1000)} s to answer`);
    this.name = "ReadStopped";
    this.why = why;
  }
}

const requestSignals = () => (globalThis.sectionaryRequestSignal ??= new AsyncLocalStorage<AbortSignal>());

/**
 * Runs `fn` for this request: a limited() read inside it is also cancelled
 * when the browser goes away (it moved to another tab), instead of finishing
 * for nobody. Not for an answer that waiting visitors share (response-cache.ts):
 * one of them leaving must not fail it for the rest.
 */
export function forRequest<T>(request: Request, fn: () => T): T {
  return requestSignals().run(request.signal, fn);
}

/**
 * Sends one heavy read and cancels it once it has taken READ_LIMIT_MS, or
 * when the browser of the request around it (forRequest) has gone. A
 * cancelled read fails with ReadStopped. The database stops working on it
 * (postgres.js sends a cancel request, which the Supabase pooler passes on),
 * and one still waiting for a connection never takes one.
 *
 * Give it a query no one else awaits, straight from sql`...`: not a fragment
 * that goes inside another query, which must never be cancelled.
 */
export function limited<T>(query: PromiseLike<T> & { cancel(): unknown }, ms = READ_LIMIT_MS, grace = CANCEL_GRACE_MS): Promise<T> {
  const signal = requestSignals().getStore();
  // Not sent at all: once a query is sent, a cancel does not keep it off a connection.
  if (signal?.aborted) return Promise.reject(new ReadStopped("gone"));
  return new Promise<T>((resolve, reject) => {
    let stopped: ReadStopped | undefined;
    let wedged: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(timer);
      clearTimeout(wedged);
      signal?.removeEventListener("abort", onAbort);
    };
    const stop = (why: ReadStopped) => {
      if (stopped) return;
      stopped = why;
      query.cancel();
      // A cancel stops what the database is running. A query wedged between the
      // app and the pooler (8 Dec 2026: the database waiting for the app's next
      // message, the app waiting for the database's answer) is running nothing,
      // so it never hears it. Answer anyway: the database ends that session by
      // itself (transaction_timeout, migration 0036).
      wedged = setTimeout(() => {
        console.error(`[db] a read did not stop ${grace / 1000} s after its cancel: its connection looks wedged`);
        settle();
        reject(why);
      }, grace);
    };
    const timer = setTimeout(() => stop(new ReadStopped("slow", ms)), ms);
    const onAbort = () => stop(new ReadStopped("gone"));
    signal?.addEventListener("abort", onAbort, { once: true });
    query.then(
      (rows) => { settle(); resolve(rows); },
      (error: unknown) => { settle(); reject(stopped ?? error); },
    );
  });
}

/** True for a read stopped because the browser left. By name too: Next.js may load this module more than once. */
export const browserLeft = (error: unknown) =>
  error instanceof Error && error.name === "ReadStopped" && (error as ReadStopped).why === "gone";

/**
 * Encrypted unless the URL says otherwise (sslmode=...) or the database is on
 * this machine. Hosted on AWS, the app reaches Supabase across the internet.
 */
export function needsTls(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.searchParams.has("sslmode")) return false;
    return !["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname);
  } catch {
    return false;
  }
}

/**
 * An array parameter as a Postgres array literal; cast it in SQL (`${pgArray(xs)}::text[]`).
 *
 * Not sql.array(): with prepare: false (the Supabase pooler) postgres.js picks
 * an array's type from a map it fills only once a connection has fetched the
 * server's array types, so the first queries on a fresh pool send ["a","b"] as
 * "a,b" and fail with "malformed array literal". Every multi-word search on a
 * cold server did. A literal does not depend on that.
 */
export function pgArray(values: readonly string[]): string {
  return `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}

/**
 * Headers for a public read that every visitor gets alike, like the wall's
 * first page. The server keeps it in memory for ten minutes and drops it at
 * once when an approval, a takedown or a hide changes what visitors see
 * (server/response-cache.ts, server/content-version.ts), since /api/blocks
 * takes the database two seconds or more to build. CloudFront and the browser
 * keep it for a minute between them (the browser counts the age CloudFront
 * sends), so a reload, Back, or switching Web / Mobile and back does not ask
 * again, and a decision shows about a minute after it is made.
 *
 * No stale-while-revalidate: with a day of it, whoever came back to a page they
 * had open that day saw the old copy first and the new one only on the load
 * after. On 15 Dec 2026 a store showed 1 page, right after 12 were approved.
 * The server answers from memory, so asking it again costs a visitor little.
 */
export const PUBLIC_CACHE = { "Cache-Control": "public, max-age=60, s-maxage=60" };

export function apiError(error: unknown) {
  // Nobody is waiting for this answer, and leaving a tab is no fault worth a log line.
  if (browserLeft(error)) return new Response(null, { status: 499 });
  console.error(error);
  const message = error instanceof Error && error.message.includes("DATABASE_URL") ? error.message : "Database request failed";
  return Response.json({ error: message, code: "DATABASE_ERROR" }, { status: 503 });
}
