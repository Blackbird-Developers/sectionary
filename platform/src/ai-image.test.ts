// npm test: the blimp-ai image (platform/Dockerfile), in which `npm run ai` runs in AWS, holds what the commands
// need: every file src/ai.ts imports, the model database's migrations, the trainer they send to SageMaker, and every
// package they import. Anything missing would only show when a command failed in AWS. And nothing else goes in: no
// settings, no data, no tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { AI_MIGRATIONS_DIR } from "./ai-db.js";
import { TRAINER_DIR, TRAINER_FILES } from "./ai-train.js";

const REPO = resolve(import.meta.dirname, "../..");
const inRepo = (file: string) => relative(REPO, file).replaceAll("\\", "/");
const read = (file: string) => readFile(resolve(REPO, file), "utf8");

/** Every local file `entry` imports, itself included, as paths in the repository; and every package they import. */
async function importsOf(entry: string): Promise<{ files: string[]; packages: string[] }> {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = async (file: string): Promise<void> => {
    if (files.has(file)) return;
    files.add(file);
    const code = await readFile(file, "utf8");
    for (const m of code.matchAll(/^\s*(?:import|export)\s[^;]*?\sfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith("node:")) continue;
      if (!spec.startsWith(".")) {
        packages.add(spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/"));
        continue;
      }
      const target = resolve(dirname(file), spec.replace(/\.js$/, ".ts"));
      assert.ok(existsSync(target), `${inRepo(file)} imports ${spec}, which is not there`);
      await visit(target);
    }
  };
  await visit(resolve(REPO, entry));
  return { files: [...files].map(inRepo).sort(), packages: [...packages].sort() };
}

/** What a Dockerfile copies in: the sources of its COPY lines. */
const copied = (dockerfile: string) =>
  dockerfile.split("\n").filter((line) => /^COPY\s/.test(line)).flatMap((line) => line.trim().split(/\s+/).slice(1).filter((w) => !w.startsWith("--")).slice(0, -1));

/** A .dockerignore pattern as a regular expression for what it names and everything under it. */
function pattern(glob: string): RegExp {
  const body = glob.replace(/^\/+|\/+$/g, "").split(/(\*\*\/|\*\*|\*|\?)/).map((part) =>
    part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&"),
  ).join("");
  return new RegExp(`^${body}(?:/.*)?$`);
}

/** Whether a .dockerignore lets a file into the build: the last pattern that names it decides. */
function letIn(file: string, ignore: string): boolean {
  let inside = true;
  for (const line of ignore.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))) {
    const keep = line.startsWith("!");
    if (pattern(keep ? line.slice(1) : line).test(file)) inside = keep;
  }
  return inside;
}

test("the blimp-ai image holds every file npm run ai imports, the migrations, the trainer, and the packages they need", async () => {
  const [dockerfile, ignore, pkg] = await Promise.all([read("platform/Dockerfile"), read("platform/Dockerfile.dockerignore"), read("platform/package.json")]);
  const { files, packages } = await importsOf("platform/src/ai.ts");
  assert.ok(files.includes("platform/src/ai-store.ts") && files.includes("web/src/lib/review-rules.ts"), files.join("\n"));
  const trainer = TRAINER_FILES.map((name) => inRepo(resolve(TRAINER_DIR, name)));
  const migrations = (await readdir(AI_MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).map((name) => inRepo(resolve(AI_MIGRATIONS_DIR, name)));
  assert.ok(migrations.includes("platform/ai-db/0001_versions.sql"), migrations.join("\n"));
  const sources = copied(dockerfile);
  for (const file of [...files, ...migrations, ...trainer, "platform/package.json", "platform/package-lock.json"]) {
    assert.ok(letIn(file, ignore), `platform/Dockerfile.dockerignore keeps ${file} out of the image`);
    assert.ok(sources.some((s) => file === s || file.startsWith(`${s.replace(/\/+$/, "")}/`)), `platform/Dockerfile does not copy ${file}`);
  }
  const { dependencies = {}, devDependencies = {} } = JSON.parse(pkg) as Record<string, Record<string, string> | undefined>;
  for (const name of [...packages, "tsx"]) {
    assert.ok(name in dependencies || name in devDependencies, `${name} is not in platform/package.json, so npm ci does not put it in the image`);
  }
  assert.match(dockerfile, /^ENTRYPOINT \["node", "--import", "tsx", "src\/ai\.ts"\]\r?$/m, "it runs npm run ai's file, as tsx does");
});

test("no settings, no data and no tests go into the image", async () => {
  const ignore = await read("platform/Dockerfile.dockerignore");
  for (const file of [
    "platform/.env", "web/.env.local", ".env", "platform/data/ai/5f0c1a2b3c4d/train.jsonl", "platform/node_modules/sharp/package.json",
    "platform/src/ai.test.ts", "platform/trainer/test_blimp_trainer.py", "platform/trainer/__pycache__/job.cpython-313.pyc", "web/src/server/reviews.ts",
  ]) {
    assert.ok(!letIn(file, ignore), `${file} would go into the image`);
  }
});
