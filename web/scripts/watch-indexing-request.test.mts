// The indexing request form, checked without a browser: which addresses it takes, and exactly what it renders for
// each status the server can give. `npm test` picks this file up. What needs a real page (typing, Enter, a second
// click, a slow or failed save, a reload, a change of account) is in watch-indexing-request.browser.mjs.
//
//   node --test --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/watch-indexing-request.test.mts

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

const { WatchIndexingRequest, storeHost, INDEXING_PRIVACY_NOTE, INDEXING_REQUESTED, INDEXING_ACTION, INDEXING_DECLINED, INDEXING_REASON_LABEL } = await import("../src/components/watch-indexing-request.tsx");
type Props = Parameters<typeof WatchIndexingRequest>[0];

const never = () => new Promise<void>(() => {});
const html = (props: Partial<Props>, children?: string) =>
  renderToStaticMarkup(createElement(WatchIndexingRequest, { accountKey: "account-1", address: "beanpost.example", status: "none", onSave: never, ...props }, children));
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const count = (markup: string, part: string) => markup.split(part).length - 1;
/** Words that belong to staff. None may reach a customer who is waiting, in what is shown or what is read out. */
const STAFF_ONLY = /progress|histor|cancel|withdraw|approv|reject|declin|review|check|captur|crawl|queue|hold|held|retry|fail|error|publish|pending|staff|demand|other customer|\d/i;

test("the wording is exactly what was agreed", () => {
  assert.equal(INDEXING_PRIVACY_NOTE, "All of your requests are private. You are requesting to index a store that you have not found in our existing library.");
  assert.equal(INDEXING_REQUESTED, "Site Indexing Requested");
  assert.equal(INDEXING_ACTION, "Add to Watch");
  assert.equal(INDEXING_DECLINED, "Your request was declined");
  assert.equal(INDEXING_REASON_LABEL, "Reasoning:");
});

test("an address is judged from its text alone", () => {
  for (const [typed, host] of [
    ["beanpost.example", "beanpost.example"],
    ["  Beanpost.Example  ", "beanpost.example"],
    ["www.beanpost.example/shop?ref=1", "www.beanpost.example"],
    ["https://beanpost.example", "beanpost.example"],
    ["HTTP://shop.beanpost.example/", "shop.beanpost.example"],
    ["beanpost.example.", "beanpost.example"],
    ["bücher.example", "xn--bcher-kva.example"],
  ]) assert.equal(storeHost(typed), host, typed);
  for (const typed of [
    "", "   ", "beanpost", "bean post.example", "localhost", "127.0.0.1", "http://[::1]/", "beanpost.example:8080", "user:secret@beanpost.example",
    "ftp://beanpost.example", "javascript:alert(1)", "mailto:owner@beanpost.example", "file:///etc/hosts", "-bad.example", "beanpost..example", ".example",
    "beanpost.example/" + "a".repeat(2100), "a".repeat(64) + ".example",
  ]) assert.equal(storeHost(typed), null, typed);
});

test("before a request: the searched address, one action, the note once, and nothing else to press", () => {
  const form = html({ address: "www.beanpost.example/shop" });
  assert.equal(count(form, "<form"), 1);
  assert.equal(count(form, "<input"), 1);
  assert.match(form, /<input[^>]* value="www\.beanpost\.example\/shop"/);
  assert.equal(count(form, "<button"), 1);
  assert.match(form, /<button[^>]* type="submit"[^>]*>Add to Watch<\/button>/);
  assert.equal(count(form, "<a "), 0);
  assert.equal(count(text(form), INDEXING_PRIVACY_NOTE), 1);
  assert.equal(text(form), `Store address ${INDEXING_ACTION} ${INDEXING_PRIVACY_NOTE}`);
  // The field is labelled, and the note is read out with it.
  const [, labelFor] = form.match(/<label for="([^"]+)"/) ?? [];
  const [, noteId] = form.match(/<p id="([^"]+)"[^>]*>(?:(?!<\/p>)[\s\S])*All of your requests/) ?? [];
  assert.ok(labelFor && noteId);
  assert.match(form, new RegExp(`<input[^>]* id="${labelFor}"`));
  assert.match(form, new RegExp(`<input[^>]* aria-describedby="${noteId}"`));
  assert.doesNotMatch(form, / aria-(invalid|busy|disabled)=/);
});

test("once requested: one line, whatever was searched and whoever asks", () => {
  const waiting = html({ status: "requested" });
  assert.equal(text(waiting), "Site Indexing Requested");
  assert.equal(count(waiting, "Site Indexing Requested"), 1);
  assert.doesNotMatch(waiting, /<(form|input|button|a|label|ol|ul|details|progress|time)\b/);
  assert.doesNotMatch(waiting, /All of your requests/);
  assert.match(waiting, /<p[^>]* role="status"[^>]*>Site Indexing Requested<\/p>/);
  // Nothing staff-only in what is shown, nor in a label, title or description a screen reader would read out.
  assert.doesNotMatch(text(waiting).replace(INDEXING_REQUESTED, ""), STAFF_ONLY);
  assert.doesNotMatch(waiting, /aria-label|aria-description|title=|alt=|data-/);
  // The same answer from the server gives the same screen: no address, account, date or count leaks into it.
  assert.equal(html({ status: "requested", address: "www.kiln-and-clay.example/shop", accountKey: "account-2" }), waiting);
  assert.equal(html({ status: "requested" }, "Choose this store"), waiting);
});

test("declined: the two agreed lines, staff's reason as plain text, and the form to ask again", () => {
  const declined = html({ status: "declined", declineReason: "  We only index stores that sell online.  ", address: "www.beanpost.example/shop" });
  assert.equal(text(declined), `Your request was declined Reasoning: We only index stores that sell online. Store address ${INDEXING_ACTION} ${INDEXING_PRIVACY_NOTE}`);
  assert.match(declined, /<p[^>]* role="status"[^>]*>Your request was declined<\/p>/);
  // The same single form as before a request, under the two lines: one field, one action, the note once.
  assert.equal(count(declined, "<form"), 1);
  assert.equal(count(declined, "<input"), 1);
  assert.equal(count(declined, "<button"), 1);
  assert.match(declined, /<input[^>]* value="www\.beanpost\.example\/shop"/);
  assert.equal(count(text(declined), INDEXING_PRIVACY_NOTE), 1);
  assert.doesNotMatch(declined, /<(a|ol|ul|details|progress|time)\b/);
  assert.doesNotMatch(declined, /Site Indexing Requested/);
  assert.doesNotMatch(declined, /aria-label|aria-description|title=|alt=/);
  // What staff wrote is shown as text, never run as markup.
  const marked = html({ status: "declined", declineReason: "<img src=x onerror=alert(1)> & more" });
  assert.doesNotMatch(marked, /<img/);
  assert.match(marked, /&lt;img src=x onerror=alert\(1\)&gt; &amp; more/);
  // No reason from the server: the first line alone, without an empty label.
  for (const declineReason of [undefined, "", "   "]) assert.match(text(html({ status: "declined", declineReason })), /^Your request was declined Store address /);
  // A reason is shown only with a declined request, and a declined request never shows the page's choice.
  for (const status of ["none", "requested", "published"] as const) assert.doesNotMatch(html({ status, declineReason: "Left over" }, "Choose"), /Left over|declined/);
  assert.doesNotMatch(html({ status: "declined", declineReason: "No" }, "Choose this store"), /Choose this store/);
});

test("the page's own choice shows only when the server says published", () => {
  assert.equal(html({ status: "published" }, "Choose this store"), "Choose this store");
  assert.equal(html({ status: "published" }), "");
  for (const status of ["none", "requested", "declined"] as const) assert.doesNotMatch(html({ status }, "Choose this store"), /Choose this store/);
});

test("it keeps nothing in the browser and reaches nothing by itself", () => {
  const code = ts.sys.readFile(fileURLToPath(new URL("../src/components/watch-indexing-request.tsx", import.meta.url))) ?? "";
  assert.ok(code.length > 0);
  assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|document\.cookie|\bfetch\(|XMLHttpRequest|sendBeacon|setTimeout|setInterval|Date\.now|new Date/);
});
