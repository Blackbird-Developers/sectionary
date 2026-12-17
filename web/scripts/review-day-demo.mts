// My day on this computer, with the committed sample stores and four made-up people:
//
//   npm run review-day:demo       # from web/, then open the address it prints
//
// A throwaway database and a stand-in for the task board. Nothing is sent to a real board and nothing is kept: stopping
// it ends both. /alex, /sam, /jo and /lead sign you in, each ending the last. /board is what the task board would hold,
// and can be taken down or made to lose an answer, to see My day wait and catch up.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import postgres from "postgres";
import { seedDay, standInBoard } from "./review-day-seed.mts";
import { minutes } from "../src/lib/review-day.ts";

const PORT = Number(process.env.PORT) || 3220;
const seed = await seedDay();
// Here Jo reviews like everyone else and settles on top, as the team has it.
await seed.q("UPDATE review_people SET can_sites=true, can_design=true WHERE user_id=$1", [seed.jo.id]);
const { planDay } = await import("@/server/review-day-store");
const { sendDays } = await import("@/server/review-day-board");
const { database } = await import("@/server/db");
await database().begin((tx) => planDay(tx));
// The app opens its own connection, and this small database takes few at a time.
clearInterval((globalThis as { sectionaryContentWatch?: { timer?: NodeJS.Timeout } }).sectionaryContentWatch?.timer);
await database().end();

const board = standInBoard();
// A connection of its own for each send: this small database is shared with the app.
async function send() {
  const sql = postgres(seed.local.url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await sql`UPDATE review_day_sync SET next_try_at=now() WHERE problem IS DISTINCT FROM 'no-member'`;
    return await sendDays(sql, board);
  } finally { await sql.end(); }
}
const page = (last: string) => `<!doctype html><meta charset="utf-8"><title>Stand-in task board</title>
<style>body{font:15px/1.5 system-ui;max-width:820px;margin:40px auto;padding:0 16px}td,th{text-align:left;padding:8px 14px 8px 0;border-bottom:1px solid #ddd}a{margin-right:14px}</style>
<h1>Stand-in task board</h1><p>One task for each person and day. This is everything it is told. ${last}</p>
<table><tr><th>Task</th><th>Person</th><th>Day</th><th>Reviews</th><th>Blocked</th><th>Time</th><th>Finished</th></tr>
${[...board.tasks].map(([ref, d]) => `<tr><td>${ref}</td><td>${d.member}</td><td>${d.date}</td><td>${d.done} of ${d.total}</td><td>${d.blocked}</td><td>${minutes(d.seconds)}</td><td>${d.finished ? "Yes" : "No"}</td></tr>`).join("")}</table>
<p>It is now: <b>${{ up: "working", down: "down", lost: "saving, but losing its answers" }[board.mode]}</b></p>
<p><a href="/board">Send again</a><a href="/board?mode=up">Working</a><a href="/board?mode=down">Down</a><a href="/board?mode=lost">Loses its answers</a></p>`;

const people: Record<string, { cookie: string }> = { "/alex": seed.alex, "/sam": seed.sam, "/jo": seed.jo, "/lead": seed.lead };
createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const who = people[url.pathname];
  if (who) return void response.writeHead(302, { "set-cookie": `${who.cookie}; Path=/; HttpOnly; SameSite=Lax`, location: `http://localhost:${PORT}/review/day` }).end();
  // The sample stores come without their pictures: a drawn one stands in for each.
  if (/\.(jpe?g|png|webp|avif)$/.test(url.pathname)) {
    return void response.writeHead(200, { "content-type": "image/svg+xml", "access-control-allow-origin": "*" }).end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240"><rect width="400" height="240" fill="#e6ebf2"/><rect x="24" y="28" width="180" height="16" rx="4" fill="#b7c3d4"/><rect x="24" y="56" width="120" height="10" rx="4" fill="#cbd5e2"/><rect x="24" y="90" width="352" height="110" rx="8" fill="#d5dde8"/><text x="200" y="150" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#5c6b80">Sample picture</text></svg>');
  }
  if (url.pathname !== "/board") return void response.writeHead(404).end("Open /alex, /sam, /jo, /lead or /board");
  const mode = url.searchParams.get("mode");
  if (mode === "up" || mode === "down" || mode === "lost") board.mode = mode;
  const out = await send().catch((e: Error) => e);
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(out instanceof Error ? `The last send failed: ${out.message}` : `Last send: ${out.sent} went through, ${out.waiting} waiting.`));
}).listen(PORT + 1, "127.0.0.1");

const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "-p", String(PORT)], {
  stdio: "inherit",
  env: { ...process.env, NEXT_PUBLIC_BLOCKS_SRC: "/api/blocks", NEXT_PUBLIC_STORES_SRC: "/api/stores", NEXT_PUBLIC_SITES_SRC: "/api/sites", NEXT_PUBLIC_ASSET_BASE: `http://localhost:${PORT + 1}` },
});
const door = `http://localhost:${PORT + 1}`;
console.log(`\nSign in as Alex: ${door}/alex   Sam: ${door}/sam   Jo: ${door}/jo   the lead: ${door}/lead   The stand-in task board: ${door}/board\n`);
app.on("exit", async (code) => { await seed.local.stop(); process.exit(code ?? 0); });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.kill(signal));
