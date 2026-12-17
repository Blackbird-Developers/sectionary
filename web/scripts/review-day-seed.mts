// A throwaway database with the committed sample stores and four made-up people, for the My day checks and its demo.
// Alex judges stores and rates them, Sam rates, Jo settles, and the lead sees the team's day.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { startLocalDb } from "../../platform/src/local-db.ts";
import type { DayBoard, DaySummary } from "../src/server/review-day-board.ts";

const run = promisify(execFile);
const platform = resolve(import.meta.dirname, "../../platform");

export async function seedDay() {
  const local = await startLocalDb();
  Object.assign(process.env, { DATABASE_URL: local.url, DATABASE_POOL_MAX: "1", PLAN_GATES: "off", AUTH_ENCRYPTION_KEY: "acceptance-key", DESIGN_REBUILD_DELAY_MS: "3600000", REVIEW_DAY: "on", REVIEW_DAY_BOARD: "on" });
  const q = async <T,>(text: string, params: unknown[] = []) => (await local.db.query<T>(text, params)).rows;
  const script = (...args: string[]) => run(process.execPath, ["--import", "tsx", ...args], { cwd: platform, env: process.env, maxBuffer: 1 << 26 });
  await script("src/import.ts", resolve(platform, "../fixtures/manifests"));
  await script("src/approve.ts", "--all", "--by", "test", "--apply");
  const accounts = await import("@/server/accounts");
  const person = async (n: number, name: string, role: { sites?: boolean; design?: boolean; settle?: boolean; team?: boolean; stores?: number; board?: string | null }) => {
    const auth = `00000000-0000-4000-8000-00000000000${n}`;
    await q("INSERT INTO auth.users (id) VALUES ($1)", [auth]);
    const user = await accounts.upsertUser(auth, `${name.toLowerCase()}@demo.test`);
    await q("UPDATE users SET is_staff=true, name=$2, onboarded_at=now() WHERE id=$1", [user.id, name]);
    await q("INSERT INTO review_people (user_id, active, can_sites, can_design, can_settle, sees_team, stores_a_day, board_member) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [user.id, !role.team, role.sites ?? false, role.design ?? false, role.settle ?? false, role.team ?? false, role.stores ?? 2, role.board === undefined ? `member-${name.toLowerCase()}` : role.board]);
    const session = await accounts.createSession(user.id, "demo");
    return { id: user.id, name, cookie: `${accounts.SESSION_COOKIE}=${encodeURIComponent(session.token)}` };
  };
  const alex = await person(1, "Alex", { sites: true, design: true });
  const sam = await person(2, "Sam", { design: true });
  const jo = await person(3, "Jo", { settle: true });
  const lead = await person(4, "Lead", { team: true });
  return { local, q, alex, sam, jo, lead };
}

/** A stand-in for the task board, in memory. `mode`: "down" refuses everything; "lost" saves a new task, then never answers. */
export function standInBoard() {
  const tasks = new Map<string, DaySummary>();
  const board: DayBoard & { tasks: typeof tasks; mode: "up" | "down" | "lost"; created: number } = {
    tasks, mode: "up", created: 0,
    async find(key) { if (board.mode === "down") throw new Error("down"); return [...tasks].find(([, t]) => t.key === key)?.[0] ?? null; },
    async create(day) {
      if (board.mode === "down") throw new Error("down");
      const ref = `DAY-${++board.created}`;
      tasks.set(ref, day);
      if (board.mode === "lost") throw new Error("timed out");
      return ref;
    },
    async update(ref, day) { if (board.mode === "down") throw new Error("down"); tasks.set(ref, day); },
  };
  return board;
}
