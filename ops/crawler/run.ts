// The crawler's commands in AWS (docs/CRAWLER-AWS.md): what the sectionary-crawler image (ops/crawler/Dockerfile)
// runs. It takes a command as it goes after `npm run` on a computer, such as `crawl --report` or `import ../data`, and
// runs it as npm would, in the folder npm would: the repository, or platform/ for the platform commands the capture
// lane uses (import, retakes, recipes, the instant retakes' retake-run and retake-dispatch, and the A/B tests pass's ab-library, ab-import, ab-report and ab-describe, ab-asked for the answers ab-capture --asked reads, ab-broken for Blimp's answers from what ab-capture found, ab-outcomes for how each run went for an answer, ab-run, which does all of that for the answers queued, and name-pages for what a new page is called). Commands joined
// by && run one after another, as in a shell, and the first that fails ends the run with its exit code.
//
//   node --import tsx ops/crawler/run.ts crawl --report
//   node --import tsx ops/crawler/run.ts retakes --plan retakes.json "&&" crawl --retakes retakes.json
//   (a pasted `npm run` in front, and the `--` after the command's name, are dropped)
//
// What the crawler keeps between runs is under CRAWLER_STATE (/mnt/crawler: the crawler's EFS file system in AWS).
// The image links data/, data-archive/, seeds/ and the two plan files (retakes.json and recipes.json, in the
// repository and in platform/) to it. Before the first command this makes those folders, and brings this commit's
// seed lists into seeds/ the way git pull brings them into a checkout: a list the crawler has not changed since takes
// this commit's version; one it has changed in AWS stays as it is, and the log says so.
//
// A stop, which ECS sends as SIGTERM when the task is stopped, goes on to the running command as SIGTERM: a crawl
// finishes the pages in flight and hands its stores back to the queue, as after Ctrl+C on a computer. The commands
// after it do not start.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The repository: /app in the image. */
export const REPO = path.resolve(import.meta.dirname, "../..");

/**
 * The capture lane's commands that live in platform/ (Lane B's package): the importer, the two plans a crawl reads, and
 * the A/B tests pass's (README, "The A/B tests pass"): the stores it visits, the import and report of what it saw, and
 * what each version does in plain words (ab-describe, docs/CONTRACTS.md); the "Can picture" answers that ab-capture
 * --asked pictures (ab-asked, docs/AB-PINNING.md); Blimp's own answer for the tests ab-capture found cannot show
 * (ab-broken, docs/AB-PINNING.md); how each run went for an answer (ab-outcomes, docs/AB-PINNING.md); the run that
 * does all of that for the answers the review queues (ab-run, docs/CRAWLER-AWS.md, "A/B pictures"); what a page is
 * called, when its address and title do not say (name-pages, web/src/lib/page-names.ts); the instant retakes' run
 * and dispatcher (docs/CRAWLER-AWS.md, "Instant retakes"); and the two taggers, which need the database and, for
 * tag-blocks, Claude's key, and so run here where both are (rule-tag is free; tag-blocks costs money and stops at its
 * own cap, platform/src/tagger.ts: `tag-blocks submit --dry-run` prints the price and sends nothing).
 */
export const PLATFORM_COMMANDS: readonly string[] = ["import", "retakes", "recipes", "ab-library", "ab-import", "ab-report", "ab-describe", "ab-asked", "ab-broken", "ab-outcomes", "ab-run", "name-pages", "retake-run", "retake-dispatch", "tag-blocks", "rule-tag"];

/** The repository's scripts that have no place in a task, and why. */
export const NOT_IN_AWS: Readonly<Record<string, string>> = {
  viewer: "the viewer is a web page on a computer (localhost:4321); in AWS, captures are looked at after the import, in the app",
  test: "the tests run on a computer, before a pull request",
  typecheck: "the type-check runs in CI, on every pull request",
  "watch-look:art": "a demonstration on made-up pages served by the computer it runs on (BLIMP-67); it never visits a store",
  "watch-look:pages": "a check of ten made-up store homepages served by the computer it runs on (BLIMP-67); it never visits a store",
  "watch-look:cases": "a check of two made-up store homepages for Watch's known weak spots, served by the computer it runs on (BLIMP-91); it never visits a store",
  "watch-look:irish": "a made-up Irish homepage served by the computer it runs on, checked or kept open for a local weekly run (BLIMP-92); it never visits a store",
};

/** Kept between runs, under CRAWLER_STATE. */
export const STATE_FOLDERS: readonly string[] = ["data", "data-archive", "seeds", "plans"];

/** What run.ts remembers in the kept seeds/ folder: each list's version in the last commit that ran. */
export const SEEDS_RECORD = ".from-git.json";

export type Scripts = { root: Record<string, string>; platform: Record<string, string> };
export type Step = { name: string; args: string[]; folder: "root" | "platform" };

/** The scripts of the repository's package.json and of platform/'s. */
export function readScripts(repo = REPO): Scripts {
  const scripts = (dir: string) =>
    (JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
  return { root: scripts(repo), platform: scripts(path.join(repo, "platform")) };
}

/** The commands this runs, for the message that lists them. */
export function commandNames(scripts: Scripts): string {
  const root = Object.keys(scripts.root).filter((name) => !(name in NOT_IN_AWS));
  return `Commands: ${root.join(", ")}; and in platform/: ${PLATFORM_COMMANDS.join(", ")}.`;
}

/** A command line's steps: the words between &&, each a command as it goes after `npm run`, with its arguments. */
export function parseSteps(words: readonly string[], scripts: Scripts): Step[] {
  const groups: string[][] = [[]];
  for (const word of words) {
    if (word === "&&") groups.push([]);
    else if (/^[();<>|&]+$/.test(word)) {
      throw new Error(`"${word}" needs a shell. Only && joins commands here: a && b runs b once a has worked.`);
    } else groups[groups.length - 1].push(word);
  }
  return groups.map((group): Step => {
    const [name, ...args] = group[0] === "npm" && (group[1] === "run" || group[1] === "run-script") ? group.slice(2) : group;
    if (!name) throw new Error(groups.length > 1 ? "A command is missing next to &&." : `No command given. ${commandNames(scripts)}`);
    if (name === "cd") {
      throw new Error("Leave out cd: each command runs in its own folder, as on a computer (crawl in the repository, "
        + "import in platform/), so paths are written as there, for example import ../data.");
    }
    if (args[0] === "--") args.shift();
    if (PLATFORM_COMMANDS.includes(name)) {
      if (!(name in scripts.platform)) throw new Error(`platform/package.json has no script ${name}.`);
      return { name, args, folder: "platform" };
    }
    if (name in NOT_IN_AWS) throw new Error(`${name} does not run in AWS: ${NOT_IN_AWS[name]}.`);
    if (!(name in scripts.root)) throw new Error(`There is no command ${name}. ${commandNames(scripts)}`);
    return { name, args, folder: "root" };
  });
}

/**
 * What npm would start for a step, and where: its script's words with the step's arguments after them; node is this
 * node, and tsx its own entry point, which is how scripts/with-dns-pool.mjs starts it too. No shell is in between, so
 * the arguments arrive as they were given, and a stop reaches the command itself.
 */
export function commandOf(step: Step, scripts: Scripts, repo = REPO): { file: string; args: string[]; cwd: string } {
  const cwd = step.folder === "platform" ? path.join(repo, "platform") : repo;
  const script = scripts[step.folder][step.name];
  if (/[^\w ./:=@-]/.test(script)) throw new Error(`npm run ${step.name} is "${script}", which needs a shell; run.ts starts plain commands only.`);
  const [program, ...words] = script.trim().split(/\s+/);
  if (program === "node") return { file: process.execPath, args: [...words, ...step.args], cwd };
  if (program === "tsx") return { file: process.execPath, args: [path.join(cwd, "node_modules", "tsx", "dist", "cli.mjs"), ...words, ...step.args], cwd };
  throw new Error(`npm run ${step.name} starts ${program}; run.ts starts node and tsx scripts only.`);
}

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/**
 * Brings the commit's seed lists (`fromGit`) into the kept seeds folder the way git pull brings them into a checkout:
 * a list that is not there yet is copied, a list the crawler has not changed since the last commit that ran takes this
 * commit's version, and a list the crawler changed stays as it is. Files of the kept folder that the commit does not
 * have (the harvester's caches, for one) are left alone. Returns what it has to say, one line a list.
 */
export function syncSeeds(fromGit: string, kept: string): string[] {
  mkdirSync(kept, { recursive: true });
  const recordFile = path.join(kept, SEEDS_RECORD);
  const record = existsSync(recordFile) ? (JSON.parse(readFileSync(recordFile, "utf8")) as Record<string, string>) : {};
  const notes: string[] = [];
  for (const entry of readdirSync(fromGit, { withFileTypes: true }).filter((e) => e.isFile()).sort((a, b) => a.name.localeCompare(b.name))) {
    const from = path.join(fromGit, entry.name);
    const to = path.join(kept, entry.name);
    const commit = sha256(from);
    const last = record[entry.name];
    record[entry.name] = commit;
    if (!existsSync(to)) {
      copyFileSync(from, to);
      notes.push(`seeds/${entry.name}: copied from this commit.`);
      continue;
    }
    const here = sha256(to);
    if (here === commit || commit === last) continue;
    if (here === last) {
      copyFileSync(from, to);
      notes.push(`seeds/${entry.name}: this commit's version, which replaces the last one.`);
    } else {
      notes.push(`seeds/${entry.name}: kept as the crawler changed it in AWS; this commit has another version, not taken.`);
    }
  }
  writeFileSync(recordFile, JSON.stringify(record, null, 2) + "\n");
  return notes;
}

/** Makes the kept folders under `state`, and brings the commit's seed lists into its seeds/. Returns what it has to say. */
export function prepareState(state: string, seedsFromGit: string): string[] {
  for (const folder of STATE_FOLDERS) mkdirSync(path.join(state, folder), { recursive: true });
  return existsSync(seedsFromGit) ? syncSeeds(seedsFromGit, path.join(state, "seeds")) : [];
}

/** Runs the steps one after another, and resolves with the exit code the run ends with. */
export async function runSteps(steps: readonly Step[], scripts: Scripts, repo = REPO): Promise<number> {
  let running: ChildProcess | null = null;
  let stopped = false;
  const stop = () => {
    stopped = true;
    running?.kill("SIGTERM");
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    for (const [i, step] of steps.entries()) {
      if (stopped) {
        console.log(`Stopped on request: ${steps.slice(i).map((s) => s.name).join(", ")} did not start.`);
        return 130;
      }
      const { file, args, cwd } = commandOf(step, scripts, repo);
      console.log(`\n> ${[step.name, ...step.args].join(" ")}${step.folder === "platform" ? "   (in platform/)" : ""}\n`);
      const code = await new Promise<number>((resolve) => {
        const child = spawn(file, args, {
          cwd,
          stdio: "inherit",
          env: { ...process.env, PATH: [path.join(cwd, "node_modules", ".bin"), process.env.PATH].filter(Boolean).join(path.delimiter) },
        });
        running = child;
        child.on("error", (e) => {
          console.error(`${step.name} did not start: ${e.message}`);
          resolve(127);
        });
        child.on("exit", (exitCode, signal) => resolve(exitCode ?? 128 + ((signal && (constants.signals as Record<string, number>)[signal]) || 0)));
      });
      running = null;
      if (code !== 0) {
        const rest = steps.slice(i + 1);
        if (rest.length) console.error(`${step.name} ended with exit code ${code}, so ${rest.map((s) => s.name).join(", ")} did not run.`);
        return code;
      }
    }
    return 0;
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}

async function main(): Promise<void> {
  const scripts = readScripts();
  let steps: Step[];
  try {
    steps = parseSteps(process.argv.slice(2), scripts);
    for (const step of steps) commandOf(step, scripts); // a script that needs a shell is refused before anything runs
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  const state = process.env.CRAWLER_STATE;
  if (state) for (const line of prepareState(state, path.join(REPO, "seeds-from-git"))) console.log(line);
  process.exit(await runSteps(steps, scripts));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
