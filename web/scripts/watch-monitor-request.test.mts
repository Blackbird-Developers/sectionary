// The form for a store that is in the library without weekly checks, kind="monitor". Checked
// without a browser, as in watch-indexing-request.test.mts; `npm test` picks this file up.
//
//   node --test --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/watch-monitor-request.test.mts

import assert from "node:assert/strict";
import { statSync } from "node:fs";
import * as nodeModule from "node:module";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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

const { WatchIndexingRequest, INDEXING_ACTION, INDEXING_PRIVACY_NOTE, INDEXING_REQUESTED, MONITORING_NOTE, MONITORING_REQUESTED } = await import(
  "../src/components/watch-indexing-request.tsx"
);
type Props = Parameters<typeof WatchIndexingRequest>[0];

const never = () => new Promise<void>(() => {});
const html = (props: Partial<Props>, children?: string) =>
  renderToStaticMarkup(createElement(WatchIndexingRequest, { accountKey: "account-1", address: "shelfonly.example", status: "none", onSave: never, kind: "monitor", ...props }, children));
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const count = (markup: string, part: string) => markup.split(part).length - 1;
/** Words that belong to staff. None may reach a customer who is waiting. */
const STAFF_ONLY = /progress|histor|cancel|withdraw|approv|reject|declin|review|check|captur|crawl|queue|hold|held|retry|fail|error|publish|pending|staff|demand|other customer|\d/i;

test("before a request: one action and the short note, no address field", () => {
  const form = html({});
  assert.equal(count(form, "<form"), 1);
  assert.equal(count(form, "<input"), 0);
  assert.equal(count(form, "<label"), 0);
  assert.equal(count(form, "<button"), 1);
  assert.match(form, /<button[^>]* type="submit"[^>]*>Add to Watch<\/button>/);
  assert.equal(text(form), `${INDEXING_ACTION} ${MONITORING_NOTE}`);
  assert.doesNotMatch(form, /You are requesting to index/);
  // The note is read out with the button, since there is no field to carry it.
  const [, noteId] = form.match(/<p id="([^"]+)"[^>]*>(?:(?!<\/p>)[\s\S])*All of your requests/) ?? [];
  assert.ok(noteId);
  assert.match(form, new RegExp(`<button[^>]* aria-describedby="${noteId}"`));
});

test("once requested: only Weekly Monitoring Requested, whoever asks", () => {
  const waiting = html({ status: "requested" });
  assert.equal(text(waiting), MONITORING_REQUESTED);
  assert.doesNotMatch(waiting, new RegExp(INDEXING_REQUESTED));
  assert.doesNotMatch(waiting, /<(form|input|button|a|label)\b/);
  assert.match(waiting, /<p[^>]* role="status"[^>]*>Weekly Monitoring Requested<\/p>/);
  assert.doesNotMatch(text(waiting).replace(MONITORING_REQUESTED, ""), STAFF_ONLY);
  assert.equal(html({ status: "requested", address: "other.example", accountKey: "account-2" }), waiting);
});

test("declined: staff's reason and the one action again, still without a field", () => {
  const declined = html({ status: "declined", declineReason: "We already check this store's sister site." });
  assert.equal(text(declined), `Your request was declined Reasoning: We already check this store's sister site. ${INDEXING_ACTION} ${MONITORING_NOTE}`);
  assert.equal(count(declined, "<input"), 0);
  assert.equal(count(declined, "<button"), 1);
});

test("the store not in the library keeps the form as drafted", () => {
  const index = html({ kind: "index", address: "grainhouse.example" });
  assert.equal(text(index), `Store address ${INDEXING_ACTION} ${INDEXING_PRIVACY_NOTE}`);
  assert.equal(count(index, "<input"), 1);
  assert.equal(text(html({ kind: undefined, status: "requested" })), INDEXING_REQUESTED);
});

test("an unusable library address gives no action or instruction to enter an address", () => {
  for (const address of ["", "   ", "broken", "ftp://shelfonly.example"]) {
    const unavailable = html({ address });
    assert.equal(text(unavailable), "Weekly monitoring is unavailable for this store.");
    assert.doesNotMatch(unavailable, /<(form|input|button|label)\b/);
  }
  assert.match(html({ kind: "index", address: "" }), /<input\b/);
});

test("an unusable library address preserves the server decision", () => {
  assert.equal(text(html({ address: "", status: "requested" })), MONITORING_REQUESTED);
  assert.equal(text(html({ address: "", status: "published" }, "Choose store")), "Choose store");
  const declined = html({ address: "", status: "declined", declineReason: "This store has closed." });
  assert.match(text(declined), /Your request was declined Reasoning: This store has closed\./);
  assert.doesNotMatch(declined, /<(form|input|button)\b/);
});
