// Two made-up store homepages for Watch's known weak spots (fixtures/watch/cases/<store>/, labels in
// fixtures/watch/cases/cases.json), laid out like the ten in fixtures/watch/pages: the original, a copy with one real
// edit, and a copy with only week-to-week noise. Each version is captured by the real browser check (src/watch-look.ts)
// and compared by Watch's own rules (web/src/server/watch-compare.ts), and the result is set against the labels, with
// missed changes and false alarms told apart (BLIMP-91, for BLIMP-70, where the comparison is fixed).
//
//   lanternway   a page with more sections than a look keeps (40), and a new banner put at the top: is the last
//                section the look kept reported as removed?
//   brambleford  a banner whose title is plain text, not a heading, above sections that have headings, and its title
//                reworded: is the banner found, said to be unsure, or is the week wrongly quiet?
//
// The pages are served from this computer only, on 127.0.0.1: no store is contacted. The ten stores' 20 pairs are not
// touched (npm run watch-look:pages).
//
//   npm run watch-look:cases                 the four results, then the missed changes and the false alarms

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkPages, labels, type Label, type PairResult, type StoreResult } from './watch-look-pages.js';

export const CASES = path.join(import.meta.dirname, '..', 'fixtures', 'watch', 'cases');
/** What each case asks, besides whether Watch agrees with the labels. */
export type Ask = 'last-section' | 'banner';
export type Case = Label & { ask: Ask };
export const cases = (): Case[] => labels(CASES, 'cases.json') as Case[];

export const checkCases = (only?: string[]): Promise<StoreResult[]> => checkPages(only, { dir: CASES, labels: cases() });

const sectionsOf = (c: StoreResult['captures'][keyof StoreResult['captures']]) => (c.outcome === 'complete' ? c.sections : []);

/** The answer to the case's own question, for its edited pair. */
export function answer(r: StoreResult, p: PairResult): string {
  const ask = (r.label as Case).ask;
  if (ask === 'last-section') {
    const last = sectionsOf(r.captures.original).filter((s) => s.headline).at(-1)?.headline ?? null;
    const removed = p.findings.find((f) => f.kind === 'section-removed' && f.before === last);
    return last === null ? 'the original look kept no section with a heading'
      : removed ? `yes: the last section the original look kept, "${last}", is reported removed, though it is still on the page`
      : `no: the last section the original look kept, "${last}", is not reported removed`;
  }
  const t = r.label.edited.truth[0];
  const words = [t?.before, t?.after].filter((x): x is string => !!x).map((x) => x.toLowerCase());
  const names = p.findings.some((f) => [f.before, f.after].some((x) => x && words.some((w) => x.toLowerCase().includes(w))));
  if (p.outcome.startsWith('not comparable') || p.outcome.includes('skipped')) return `unsure: ${p.outcome}`;
  if (names) return 'found: a finding names the banner\'s words';
  if (!p.findings.length) return 'wrongly quiet: no change reported, the banner\'s new words were not seen';
  return 'changed, but no finding names the banner';
}

const kinds = (xs: { kind: string }[]) => xs.map((x) => x.kind).join(', ');

async function main(): Promise<void> {
  const results = await checkCases();
  console.log("Two made-up store homepages for Watch's known weak spots (simulated, BLIMP-91), each version captured by the real browser check on this computer (127.0.0.1 only).");
  console.log("Market IE, desktop 1440x900, settings 1. The worker's country is given as IE (simulated), not measured.\n");
  const missed: string[] = [], alarms: string[] = [];
  for (const r of results) {
    console.log(`${r.label.folder}  ${r.label.platform}`);
    const read = Object.entries(r.captures).map(([n, c]) => `${n} ${c.outcome === 'complete' ? sectionsOf(c).length : `failed (${(c as { failure: string }).failure})`}`).join(', ');
    console.log(`  sections read  ${read}`);
    for (const p of r.pairs) {
      console.log(`  ${p.version.padEnd(7)}${p.outcome}, ${p.findings.length} finding(s)${p.ok ? ': agrees with the labels' : ''}`);
      for (const f of p.findings.filter((f) => !p.extra.includes(f))) console.log(`    found        ${f.kind}: ${f.fact}`);
      for (const t of p.missed) {
        console.log(`    missed       ${t.kind}: ${t.before ?? '-'} -> ${t.after ?? '-'}`);
        missed.push(`${r.label.folder} ${p.version}: ${t.kind} ${t.before ?? '-'} -> ${t.after ?? '-'}`);
      }
      for (const f of p.extra) {
        console.log(`    false alarm  ${f.kind}: ${f.fact}`);
        alarms.push(`${r.label.folder} ${p.version}: ${f.fact}`);
      }
      if (p.version === 'edited') console.log(`    answer       ${answer(r, p)}`);
    }
    console.log('');
  }
  console.log(`Missed changes: ${missed.length}${missed.map((m) => `\n  ${m}`).join('')}`);
  console.log(`False alarms: ${alarms.length}${alarms.map((m) => `\n  ${m}`).join('')}`);
  const pairs = results.flatMap((r) => r.pairs);
  console.log(`\n${pairs.filter((p) => p.ok).length} of ${pairs.length} pairs agree with the labels${pairs.some((p) => !p.ok) ? ` (differ: ${results.flatMap((r) => r.pairs.filter((p) => !p.ok).map((p) => `${r.label.folder} ${p.version}${p.findings.length ? `, said ${kinds(p.findings)}` : ''}`)).join('; ')})` : ''}.`);
  if (pairs.some((p) => !p.ok)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
