// The indexing request form in a real browser, at phone and desktop width: the keyboard, the exact words, addresses
// it refuses, a second press, a slow save, a failed save and the retry, a reload while waiting, a change of account
// or store during a save, a request staff declined, and the store's choice appearing only after publication is
// confirmed.
//
// It puts scripts/watch-indexing-harness.tsx at /watch-indexing-harness for as long as it runs, starts the dev
// server, and takes both away at the end. Made-up stores and accounts; no database, no sign-in, nothing outside
// this computer. Not part of `npm test`: it needs a browser (Playwright, from the repo root's packages, and Chrome).
//
//   node scripts/watch-indexing-request.browser.mjs                 run the checks
//   node scripts/watch-indexing-request.browser.mjs --out <folder>  and save screenshots there
//   node scripts/watch-indexing-request.browser.mjs --serve         only open the harness, to try by hand
//   node scripts/watch-indexing-request.browser.mjs --url http://localhost:3237   check a harness already open
//
// PORT picks the port (3237). PW_CHROME is the path of a Chrome to use instead of the installed one.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const port = Number(process.env.PORT) || 3237;
const given = option("--url");
const out = option("--out");
const origin = (given ?? `http://localhost:${port}`).replace(/\/$/, "");
const PATH = "/watch-indexing-harness";

const NOTE = "All of your requests are private. You are requesting to index a store that you have not found in our existing library.";
const REQUESTED = "Site Indexing Requested";
const DECLINED = "Your request was declined";
const SAVE_FAILED = "We couldn't save your request. Please try again.";
const BAD_ADDRESS = "Enter the store's web address, like store.com.";
const STAFF_ONLY = /progress|histor|cancel|withdraw|approv|reject|declin|review|check|captur|crawl|queue|hold|held|retry|fail|error|publish|pending|staff|demand|other customer|\d/i;

// ---- the harness page and the dev server -------------------------------------------------------------------------

const routeDir = join(web, "src/app/watch-indexing-harness");
const routeFile = join(routeDir, "page.tsx");
const ROUTE = `// Temporary: written and removed by scripts/watch-indexing-request.browser.mjs. Never commit.
import Harness from "../../../scripts/watch-indexing-harness";

export default async function Page({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  const { state } = await searchParams;
  return <Harness initial={typeof state === "string" ? state : undefined} />;
}
`;

// `next dev` adds a note of its own to AGENTS.md. It is put back as it was, so a run leaves no change behind.
const agentsFile = join(web, "AGENTS.md");
const agentsBefore = existsSync(agentsFile) ? readFileSync(agentsFile, "utf8") : null;

let mounted = false;
let server = null;
function mount() {
  if (existsSync(routeDir)) throw new Error(`${routeDir} already exists. Remove it if an earlier run left it behind.`);
  mkdirSync(routeDir);
  writeFileSync(routeFile, ROUTE);
  mounted = true;
}
function tidy() {
  if (server && !server.killed) server.kill("SIGTERM");
  if (mounted) {
    rmSync(routeFile, { force: true });
    try {
      rmdirSync(routeDir);
    } catch {}
    mounted = false;
    if (agentsBefore !== null && readFileSync(agentsFile, "utf8") !== agentsBefore) writeFileSync(agentsFile, agentsBefore);
  }
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (tidy(), process.exit(130)));
process.on("exit", tidy);

async function start() {
  mount();
  server = spawn(process.execPath, [join(web, "node_modules/next/dist/bin/next"), "dev", "-p", String(port)], {
    cwd: web,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", DATABASE_URL: "" },
    stdio: args.includes("--serve") ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout?.on("data", (d) => (log += d));
  server.stderr?.on("data", (d) => (log += d));
  const until = Date.now() + 120_000;
  while (Date.now() < until) {
    if (server.exitCode !== null) throw new Error(`The dev server stopped.\n${log}`);
    try {
      if ((await fetch(origin + PATH)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`The harness did not open at ${origin + PATH}.\n${log}`);
}

if (args.includes("--serve")) {
  await start();
  console.log(`\nThe harness is open at ${origin + PATH}\nCtrl+C closes it and removes the temporary page.\n`);
  await new Promise(() => {});
}

// ---- the checks --------------------------------------------------------------------------------------------------

let passed = 0;
const failed = [];
async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (error) {
    failed.push(name);
    console.log(`  FAIL  ${name}\n        ${String(error?.message ?? error).split("\n").join("\n        ")}`);
  }
}

async function viewport(browser, { name, width, height }) {
  console.log(`\n${name} (${width} px)`);
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 768 });
  const page = await context.newPage();
  const outside = [];
  const problems = [];
  page.on("request", (r) => !r.url().startsWith(origin) && !r.url().startsWith("data:") && outside.push(r.url()));
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));

  const request = page.getByTestId("request");
  const field = request.getByRole("textbox", { name: "Store address" });
  const action = request.getByRole("button", { name: "Add to Watch" });
  const tool = (label) => page.getByTestId("controls").getByRole("button", { name: label, exact: true });
  const number = async (id) => Number(await page.getByTestId(id).innerText());
  const text = async () => (await request.innerText()).replace(/\s+/g, " ").trim();
  const fresh = async () => {
    await page.goto(origin + PATH);
    await tool("Start again").waitFor();
    // Hydrated: the controls answer.
    await tool("Waits").click();
    await tool("Is saved").click();
    await assert.doesNotReject(page.waitForFunction(() => document.querySelector('[aria-pressed="true"]')));
  };
  const waiting = async () => {
    await request.getByText(REQUESTED, { exact: true }).waitFor();
  };
  const shot = async (file) => {
    if (!out) return;
    mkdirSync(out, { recursive: true });
    await page.getByTestId("customer").screenshot({ path: join(out, `${file}-${width}.png`) });
  };
  const noSideways = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "the page scrolls sideways");

  await check("the form: the searched address, one action, the note once, in these exact words", async () => {
    await fresh();
    assert.equal(await field.inputValue(), "beanpost.example");
    assert.equal(await text(), `Store address Add to Watch ${NOTE}`);
    assert.equal(await request.getByText(NOTE, { exact: true }).count(), 1);
    assert.equal(await request.getByRole("button").count(), 1);
    assert.equal(await request.getByRole("textbox").count(), 1);
    assert.equal(await request.getByRole("link").count(), 0);
    // What a screen reader says for the field: its label, and the note as its description.
    const described = await field.evaluate((el) => (el.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim());
    assert.equal(described, NOTE);
    await noSideways();
    await shot("form");
  });

  await check("the keyboard reaches the field, then the action, and Enter sends the form once", async () => {
    await fresh();
    // Start from the store's name, just above the form, as a reader arriving at it would.
    await page.getByTestId("customer").getByRole("heading", { level: 1 }).click();
    await page.keyboard.press("Tab");
    assert.ok(await field.evaluate((el) => el === document.activeElement), "Tab did not reach the field first");
    await page.keyboard.press("Tab");
    assert.ok(await action.evaluate((el) => el === document.activeElement), "Tab did not reach the action second");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await waiting();
    assert.equal(await number("received"), 1);
  });

  await check("addresses that cannot be a store are refused on the page, and nothing is sent", async () => {
    await fresh();
    for (const bad of ["", "   ", "beanpost", "not a store", "localhost", "127.0.0.1", "beanpost.example:8080", "someone:secret@beanpost.example", "ftp://beanpost.example", "javascript:alert(1)"]) {
      await field.fill(bad);
      await field.press("Enter");
      await request.getByText(BAD_ADDRESS, { exact: true }).waitFor();
      assert.equal(await field.getAttribute("aria-invalid"), "true", bad);
      assert.ok(await field.evaluate((el) => el === document.activeElement), `focus left the field: ${bad}`);
      assert.equal(await request.getByText(REQUESTED).count(), 0, bad);
      // Typing clears the message.
      await field.fill("x");
      assert.equal(await request.getByText(BAD_ADDRESS).count(), 0);
    }
    assert.equal(await number("received"), 0);
    await field.fill("not a store");
    await action.click();
    await request.getByText(BAD_ADDRESS, { exact: true }).waitFor();
    await noSideways();
    await shot("invalid-address");
    // A corrected address goes through, as typed.
    await field.fill("  https://www.Beanpost.example/shop  ");
    await field.press("Enter");
    await waiting();
    assert.equal(await number("received"), 1);
  });

  await check("a slow save: Enter, five clicks and the keyboard on the button send one request, and nothing is confirmed early", async () => {
    await fresh();
    await tool("Waits").click();
    await field.press("Enter");
    await field.press("Enter");
    // Real presses at the button's place: it stays in the keyboard's path while a save is out, and must ignore them.
    const box = await action.boundingBox();
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: 3 });
    await action.press("Enter");
    await action.press("Space");
    await page.waitForTimeout(400);
    assert.equal(await number("received"), 1);
    assert.equal(await number("held"), 1);
    assert.equal(await request.getByText(REQUESTED).count(), 0, "confirmed before the server answered");
    assert.equal(await request.getByText(NOTE, { exact: true }).count(), 1);
    assert.equal(await request.locator("form").getAttribute("aria-busy"), "true");
    assert.equal(await field.inputValue(), "beanpost.example");
    await tool("Answer waiting saves").click();
    await waiting();
    assert.equal(await number("received"), 1);
    assert.equal(await text(), REQUESTED);
    // The line that replaced the form has the keyboard and the screen reader.
    assert.ok(await request.getByRole("status").evaluate((el) => el === document.activeElement), "focus did not move to the message");
  });

  await check("a failed save says so, confirms nothing, hides the reason, and can be tried again", async () => {
    await fresh();
    await tool("Fails").click();
    await field.press("Enter");
    await request.getByText(SAVE_FAILED, { exact: true }).waitFor();
    assert.equal(await request.getByText(REQUESTED).count(), 0, "a failed save was confirmed");
    assert.equal(await text(), `Store address Add to Watch ${SAVE_FAILED} ${NOTE}`);
    assert.doesNotMatch(await page.getByTestId("customer").innerText(), /staff-only|policy/i);
    assert.equal(await number("received"), 1);
    assert.equal(await field.inputValue(), "beanpost.example");
    await noSideways();
    await shot("save-failed");
    // A slow save that then fails behaves the same.
    await tool("Waits").click();
    await action.click();
    await page.waitForTimeout(200);
    assert.equal(await request.getByText(SAVE_FAILED).count(), 0, "the old message stayed during the retry");
    await tool("Fail waiting saves").click();
    await request.getByText(SAVE_FAILED, { exact: true }).waitFor();
    assert.equal(await request.getByText(REQUESTED).count(), 0);
    assert.equal(await number("received"), 2);
    await tool("Is saved").click();
    await action.click();
    await waiting();
    assert.equal(await number("received"), 3);
  });

  await check("waiting: one line and nothing else, the same through staff steps, time and a reload", async () => {
    await fresh();
    await action.click();
    await waiting();
    assert.equal(await text(), REQUESTED);
    assert.equal(await request.locator("button, input, a, summary, details, ol, ul, form, progress, time, [tabindex='0']").count(), 0);
    assert.equal(await request.locator("[aria-label], [aria-description], [title], [alt]").count(), 0);
    const tree = await request.ariaSnapshot();
    assert.equal(tree.trim(), `- status: ${REQUESTED}`);
    assert.doesNotMatch(tree.replace(REQUESTED, ""), STAFF_ONLY);
    const markup = () => request.evaluate((el) => el.innerHTML);
    const first = await markup();
    await noSideways();
    await shot("requested");
    await tool("Approve a check").click();
    await tool("Approve a check").click();
    assert.equal(await number("approvals"), 2);
    await page.waitForTimeout(1500);
    assert.equal(await markup(), first, "the waiting screen changed without publication");
    await page.reload();
    await waiting();
    assert.equal(await number("approvals"), 2, "the reload lost the pretend server's state");
    assert.equal(await markup(), first, "the waiting screen is different after a reload");
    assert.ok(await page.evaluate(() => document.activeElement === document.body), "a reload moved the focus");
    assert.equal(await number("received"), 0, "the reload sent the request again");
    await shot("requested-after-reload");
  });

  await check("a change of account during a save: the answer is not shown to the other account", async () => {
    await fresh();
    await tool("Waits").click();
    await field.fill("beanpost.example/sale");
    await action.click();
    await page.waitForTimeout(200);
    await tool("Account B").click();
    // A clean form for the other account: nothing typed by the first, not busy, no message.
    assert.equal(await field.inputValue(), "beanpost.example");
    assert.equal(await request.locator("form").getAttribute("aria-busy"), null);
    await tool("Answer waiting saves").click();
    await page.waitForTimeout(300);
    assert.equal(await request.getByText(REQUESTED).count(), 0, "account B saw account A's confirmation");
    assert.equal(await text(), `Store address Add to Watch ${NOTE}`);
    // The first account's request was saved all the same, and it sees so when it is back.
    await tool("Account A").click();
    await waiting();
    await tool("Account B").click();
    assert.equal(await request.getByText(REQUESTED).count(), 0, "account A's request shows for account B");
    // The same with a save that fails, and with a second account sending its own meanwhile.
    await tool("Start again").click();
    await tool("Waits").click();
    await action.click();
    await page.waitForTimeout(200);
    await tool("Account B").click();
    await action.click();
    await page.waitForTimeout(200);
    assert.equal(await number("received"), 2, "account B could not send while account A's save was out");
    await tool("Fail waiting saves").click();
    await request.getByText(SAVE_FAILED, { exact: true }).waitFor();
    await tool("Account A").click();
    await page.waitForTimeout(200);
    assert.equal(await request.getByText(SAVE_FAILED).count(), 0, "a failure from before the change of account is shown");
    assert.equal(await request.getByText(REQUESTED).count(), 0);
  });

  await check("a change of store during a save: the answer is not shown on the other store", async () => {
    await fresh();
    await tool("Waits").click();
    await action.click();
    await page.waitForTimeout(200);
    await tool("Kiln & Clay").click();
    assert.equal(await field.inputValue(), "www.kiln-and-clay.example/shop");
    await tool("Answer waiting saves").click();
    await page.waitForTimeout(300);
    assert.equal(await request.getByText(REQUESTED).count(), 0, "one store's confirmation shows on another");
    await tool("Beanpost").click();
    await waiting();
  });

  await check("declined: says so with staff's reason as plain text, and the customer can ask again", async () => {
    await fresh();
    await action.click();
    await waiting();
    await tool("Decline with a reason").click();
    await request.getByText(DECLINED, { exact: true }).waitFor();
    const said = await text();
    assert.match(said, /^Your request was declined Reasoning: This address is a marketplace listing/);
    assert.ok(said.includes("<b>Send us</b>"), "staff's reason was not shown as plain text");
    assert.equal(await request.locator("b").count(), 0, "staff's reason was run as markup");
    assert.equal(await request.getByText(REQUESTED).count(), 0);
    // Under the two lines, the same single form to ask again.
    assert.ok(said.endsWith(`Store address Add to Watch ${NOTE}`), said);
    assert.equal(await request.getByText(NOTE, { exact: true }).count(), 1);
    assert.equal(await request.getByRole("button").count(), 1);
    assert.equal(await request.getByRole("textbox").count(), 1);
    assert.equal(await request.locator("a, summary, details").count(), 0);
    assert.equal(await request.getByRole("status").innerText(), DECLINED);
    assert.equal(await page.getByTestId("selection").count(), 0);
    await noSideways();
    await shot("declined");
    const markup = await request.evaluate((el) => el.innerHTML);
    await page.reload();
    await request.getByText(DECLINED, { exact: true }).waitFor();
    assert.equal(await text(), said, "the declined screen reads differently after a reload");
    void markup;
    // Asking again: a bad address is still refused, a failed save can be retried, and one press sends one request.
    await field.fill("not a store");
    await field.press("Enter");
    await request.getByText(BAD_ADDRESS, { exact: true }).waitFor();
    assert.equal(await request.getByText(DECLINED).count(), 1);
    await tool("Fails").click();
    await field.fill("shop.beanpost.example");
    await field.press("Enter");
    await request.getByText(SAVE_FAILED, { exact: true }).waitFor();
    assert.equal(await request.getByText(DECLINED).count(), 1, "a failed retry hid the decline");
    await tool("Waits").click();
    await field.press("Enter");
    await field.press("Enter");
    await page.waitForTimeout(300);
    assert.equal(await number("held"), 1);
    assert.equal(await request.getByText(REQUESTED).count(), 0, "confirmed before the server answered");
    await tool("Answer waiting saves").click();
    await waiting();
    assert.equal(await text(), REQUESTED);
    assert.equal(await number("received"), 2);
    // Declined a second time: it says declined again, not the waiting line.
    await tool("Decline with a reason").click();
    await request.getByText(DECLINED, { exact: true }).waitFor();
    assert.equal(await request.getByText(REQUESTED).count(), 0);
    await tool("Is saved").click();
    await action.click();
    await waiting();
    await tool("Decline with a reason").click();
    await request.getByText(DECLINED, { exact: true }).waitFor();
    // An account that never asked, and another store, see nothing of it.
    await tool("Account B").click();
    assert.equal(await text(), `Store address Add to Watch ${NOTE}`);
    await tool("Account A").click();
    await tool("Kiln & Clay").click();
    assert.equal(await text(), `Store address Add to Watch ${NOTE}`);
  });

  await check("the store can be chosen only after publication is confirmed, and a full list keeps its store", async () => {
    await fresh();
    await action.click();
    await waiting();
    await tool("Approve a check").click();
    await tool("Approve a check").click();
    await page.waitForTimeout(1200);
    assert.equal(await page.getByTestId("selection").count(), 0, "the choice showed before publication");
    assert.equal(await text(), REQUESTED);
    await tool("Confirm publication").click();
    await page.getByTestId("selection").waitFor();
    assert.equal(await request.getByText(REQUESTED).count(), 0);
    assert.equal(await request.getByText("Beanpost is available").count(), 1);
    assert.equal(await page.getByTestId("watchlist").innerText(), "Leaf Club");
    await noSideways();
    await shot("published-parent-choice");
    // Everything from here is the page's own flow, played by the harness: asking first, and a switch that fails.
    await request.getByRole("button", { name: "Switch to Beanpost" }).click();
    assert.equal(await page.getByTestId("watchlist").innerText(), "Leaf Club", "the store was replaced before it was confirmed");
    await tool("The next switch fails").click();
    await request.getByRole("button", { name: "Confirm switch" }).click();
    await request.getByRole("alert").waitFor();
    assert.equal(await page.getByTestId("watchlist").innerText(), "Leaf Club", "a failed switch lost the store");
    await request.getByRole("button", { name: "Confirm switch" }).click();
    await request.getByText("You're watching Beanpost").or(request.getByText("You’re watching Beanpost")).waitFor();
    assert.equal(await page.getByTestId("watchlist").innerText(), "Beanpost");
    // An account that never asked sees the same store only once it is published too, and its own list.
    await tool("Account B").click();
    assert.equal(await request.getByText("Beanpost is available").count(), 1);
    assert.equal(await page.getByTestId("watchlist").innerText(), "No store yet");
    await tool("Kiln & Clay").click();
    assert.equal(await text(), `Store address Add to Watch ${NOTE}`);
  });

  await check("nothing is kept in the browser, nothing leaves this computer, and the page reports no errors", async () => {
    const kept = await page.evaluate(() => {
      const all = (s) => Object.keys(s).map((k) => `${k}=${s.getItem(k)}`);
      return [...all(localStorage), ...all(sessionStorage), document.cookie].join("\n");
    });
    assert.doesNotMatch(kept, /beanpost|kiln|request|indexing|account/i);
    assert.deepEqual(outside, [], "requests went outside this computer");
    assert.deepEqual(problems, [], "the page reported errors");
  });

  await context.close();
}

if (!given) await start();
const { chromium } = await import("playwright");
const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : { channel: "chrome" });
try {
  await viewport(browser, { name: "Phone", width: 375, height: 812 });
  await viewport(browser, { name: "Desktop", width: 1366, height: 900 });
} finally {
  await browser.close();
  tidy();
}
console.log(`\n${passed} passed, ${failed.length} failed${out ? `; screenshots in ${out}` : ""}`);
process.exit(failed.length ? 1 : 0);
