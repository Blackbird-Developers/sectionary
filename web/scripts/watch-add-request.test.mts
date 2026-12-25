// BLIMP-80: what the Watch page makes of each answer to a save on Buna's request route (POST /api/watch/requests),
// checked without a browser, as in watch-indexing-request.test.mts; `npm test` picks this file up.
//
//   node --test --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/watch-add-request.test.mts

import assert from "node:assert/strict";
import { statSync } from "node:fs";
import * as nodeModule from "node:module";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

// Node runs TypeScript but not JSX, and does not know the "@/" alias. Both are handled here, for this file only.
// (registerHooks is in Node 22.15 and later; the project's Node types are older, hence the description here.)
type Next<R> = (value: string, context: unknown) => R;
type Hooks = {
  resolve: (specifier: string, context: unknown, next: Next<unknown>) => unknown;
  load: (url: string, context: unknown, next: Next<unknown>) => unknown;
};
const { registerHooks } = nodeModule as unknown as { registerHooks: (hooks: Hooks) => void };
const src = fileURLToPath(new URL("../src/", import.meta.url));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) {
      const base = src + specifier.slice(2);
      const found = [base, `${base}.ts`, `${base}.tsx`].find((f) => statSync(f, { throwIfNoEntry: false })?.isFile());
      if (found) return next(pathToFileURL(found).href, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const code = ts.sys.readFile(fileURLToPath(url)) ?? "";
    const out = ts.transpileModule(code, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: out.outputText, shortCircuit: true };
  },
});

const { saveWatchRequest, WatchRequestNotSaved } = await import("../src/components/watch-add-request.tsx");
const { WATCH_UNAVAILABLE } = await import("../src/lib/watch.ts");

type Sent = { url: string; body: unknown };
const answer = (status: number, body: unknown) => {
  const sent: Sent[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(body === undefined ? "nope" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return sent;
};
const reason = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (e) {
    return e instanceof WatchRequestNotSaved ? e.reason : `other: ${(e as Error).message}`;
  }
};

test("a save sends only the store, never a type, and returns the server's answer", async () => {
  const saved = { host: "shelfonly.example", status: "requested", kind: "monitor", declineReason: null, profileId: null };
  const sent = answer(200, saved);
  assert.deepEqual(await saveWatchRequest("shelfonly.example"), saved);
  assert.deepEqual(sent, [{ url: "/api/watch/requests", body: { store: "shelfonly.example" } }]);
});

test("409 WATCH_UNAVAILABLE is unavailable, and never a confirmation", async () => {
  answer(409, { error: WATCH_UNAVAILABLE, code: "WATCH_UNAVAILABLE" });
  assert.equal(await reason(saveWatchRequest("blockedshop.example")), "unavailable");
});

test("409 WATCH_REQUESTS_FULL, a 400, a 500, a 404 and no network are not saved", async () => {
  answer(409, { error: "You have as many open requests as an account can have.", code: "WATCH_REQUESTS_FULL" });
  assert.equal(await reason(saveWatchRequest("a.example")), "full");
  answer(400, { error: "Type a store's address, such as store.com", code: "BAD_REQUEST" });
  assert.equal(await reason(saveWatchRequest("a.example")), "address");
  for (const [status, body] of [[500, { error: "x" }], [404, { error: "Not found", code: "NOT_FOUND" }], [200, undefined], [409, { code: "CONFLICT" }]] as const) {
    answer(status, body);
    assert.equal(await reason(saveWatchRequest("a.example")), "failed", String(status));
  }
  globalThis.fetch = (async () => { throw new TypeError("offline"); }) as typeof fetch;
  assert.equal(await reason(saveWatchRequest("a.example")), "failed");
});
