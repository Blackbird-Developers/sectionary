// An acceptance script's report, part by part, so a red run says which part failed:
//
//   const { startPart, check, crashed, finish } = acceptanceReport("review");
//   try {
//     startPart("1. schema");
//     check("migration 22: users.is_staff and block_reviews", ok, detail);
//   } catch (error) {
//     crashed(error);
//   }
//   process.exit(finish());
//
// Each part starts with a line of its own and each check prints PASS or FAIL, as before. The end of the log lists every
// failed check under its part, and the part an error stopped the script in, so nobody has to scroll up through hundreds
// of PASS lines to find it. On GitHub Actions each failure is also an error annotation (on the run's page and in the pull
// request's checks), and the step's summary lists the failures.
import { appendFileSync } from "node:fs";

type Options = { log?: (line: string) => void; logError?: (error: unknown) => void; env?: Record<string, string | undefined> };

export function acceptanceReport(suite: string, { log = console.log, logError = console.error, env = process.env }: Options = {}) {
  const onGitHub = env.GITHUB_ACTIONS === "true";
  const failures: { part: string; name: string }[] = [];
  let current = "setup";
  let parts = 0;
  let checks = 0;
  let stopped: { part: string; message: string } | undefined;

  const annotate = (message: string) => {
    if (onGitHub) log(`::error title=${property(`${suite} acceptance, part ${current}`)}::${data(message)}`);
  };
  const summarize = (markdown: string) => {
    if (!onGitHub || !env.GITHUB_STEP_SUMMARY) return;
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
    } catch {
      // The summary is a convenience: the log above holds everything.
    }
  };

  return {
    /** The checks from here on belong to this part, until the next one starts. */
    startPart: (name: string) => {
      current = name;
      parts++;
      log(`\n=== ${name}`);
    },
    /** One check: PASS, or FAIL with its detail. */
    check: (name: string, ok: boolean, detail: unknown = "") => {
      checks++;
      const why = ok ? "" : text(detail);
      log(`${ok ? "PASS" : "FAIL"}  ${name}${why ? `  (${why})` : ""}`);
      if (ok) return;
      failures.push({ part: current, name });
      annotate(why ? `${name}  (${why.slice(0, 500)})` : name);
    },
    /** The error that stopped the script, kept with the part it was in. */
    crashed: (error: unknown) => {
      logError(error);
      stopped = { part: current, message: oneLine(error instanceof Error ? error.message : String(error)) };
      annotate(`An error stopped the checks here: ${stopped.message}`);
    },
    /** Prints the end of the report; the exit code is 0 only when every check passed and no error stopped the script. */
    finish: (): number => {
      if (!failures.length && !stopped) {
        log(`\nAll ${suite} checks passed (${checks} checks in ${parts} parts)`);
        summarize(`**${suite} acceptance:** all ${checks} checks passed, in ${parts} parts.`);
        return 0;
      }
      const byPart = new Map<string, string[]>();
      for (const f of failures) byPart.set(f.part, [...(byPart.get(f.part) ?? []), f.name]);
      const lines = [""];
      if (failures.length) {
        lines.push(`${failures.length} check(s) failed, in ${byPart.size} part(s):`);
        for (const [part, names] of byPart) lines.push(`  ${part}`, ...names.map((name) => `    FAIL  ${name}`));
      }
      if (stopped) lines.push(`An error stopped the checks in part ${stopped.part}, and the checks after it did not run: ${stopped.message}`);
      log(lines.join("\n"));

      const md = [`### ${suite} acceptance: ${failures.length} check(s) failed${stopped ? ", and an error stopped the run" : ""}`, ""];
      if (failures.length) md.push("| Part | Failed check |", "|---|---|", ...failures.map((f) => `| ${cell(f.part)} | ${cell(f.name)} |`), "");
      if (stopped) md.push(`An error stopped the checks in part **${cell(stopped.part)}**, and the checks after it did not run: ${cell(stopped.message)}`);
      summarize(md.join("\n"));
      return 1;
    },
  };
}

const text = (detail: unknown): string => (typeof detail === "string" ? detail : (JSON.stringify(detail) ?? String(detail)));
const oneLine = (message: string) => message.split("\n").map((line) => line.trim()).filter(Boolean).join(" / ").slice(0, 300);
// One cell of a markdown table: a "\" goes in front of each "|", which would end the cell, and of each "\", so the text's
// own backslashes show as written.
const cell = (s: string) => s.replace(/[\\|]/g, "\\$&").replace(/\s+/g, " ");
// GitHub's workflow commands (the escapes @actions/core uses): a message may hold any text once "%", CR and LF are
// escaped; a property, like the title, also escapes ":" and ",".
const data = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const property = (s: string) => data(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
