// A/B tests in plain words, for the staff commands that print them: the tests pass
// (src/ab-pass.ts) and the platform's report (platform/src/ab-report.ts). The web app
// has its own words and applies the display rules itself (web/src/lib/ab-tests.ts,
// behind the database view ab_tests_shown).
import type { AbAudience, AbChange, AbExperiment, AbObservation, AbPageRule, AbTestType, AbToolName } from '../web/src/contracts/ab-tests.js';

/**
 * Test types no screen, API response or MCP answer shows (brief, "What we show, and what
 * we hold back"): price tests until the legal read, shipping and offer tests until the
 * owner decides (open question 2). Recorded all the same.
 */
export const HELD_BACK: ReadonlySet<AbTestType> = new Set(['price', 'shipping', 'offer']);

export const TOOL_NAMES: Record<AbToolName, string> = {
  intelligems: 'Intelligems', optimizely: 'Optimizely', vwo: 'VWO', convert: 'Convert',
  'ab-tasty': 'AB Tasty', kameleoon: 'Kameleoon', 'dynamic-yield': 'Dynamic Yield', monetate: 'Monetate',
};

export function describePages(pages: AbPageRule[]): string {
  if (!pages.length) return 'every page';
  return pages.map((p) => (p.on === 'path' && p.match === 'equals' ? p.value || '/' : p.on === 'product' ? p.value : `${p.on} ${p.match.replace(/-/g, ' ')} ${p.value}`)).join(' or ');
}

export function describeAudience(a: AbAudience): string {
  const parts: string[] = [];
  if (a.countries.length) parts.push(`visitors in ${a.countries.join(', ')}`);
  if (a.excludedCountries.length) parts.push(`not ${a.excludedCountries.join(', ')}`);
  if (a.devices.length) parts.push(`on ${a.devices.join(' or ')}`);
  parts.push(...a.rules);
  return parts.length ? parts.join('; ') : 'everyone';
}

const quote = (xs: string[]) => xs.map((x) => `"${x}"`).join(' / ');

export function describeChange(c: AbChange): string | null {
  switch (c.kind) {
    case 'text': return c.from.length ? `${quote(c.from)} -> ${quote(c.to)}` : `shows ${quote(c.to)}`;
    case 'image': return 'swaps an image';
    case 'hide': return `hides ${c.selector ?? 'part of the page'}`;
    case 'redirect': return `sends ${c.from ?? 'visitors'} to ${c.to ?? 'another page'}`;
    case 'theme': return 'shows another theme';
    case 'template': return `shows another template${c.template ? ` (${c.template})` : ''}`;
    case 'price': return 'changes prices';
    case 'shipping': return 'changes shipping';
    case 'offer': return 'changes an offer';
    case 'script': return 'runs its own script';
    case 'style': return 'adds its own styles';
    case 'other': return c.note;
    case 'class': return null; // the text it shows is the change worth reading
  }
}

/** A few lines about one experiment: what, where, for whom, the variations and what each changes. */
export function describeExperiment(e: AbExperiment): string[] {
  const held = HELD_BACK.has(e.type) ? ` [${e.type} test: never shown]` : '';
  const lines = [`${e.preview ? 'in preview: ' : ''}${e.type} test on ${describePages(e.pages)} for ${describeAudience(e.audience)}${held}`];
  lines.push(`  ${e.variations.map((v) => `${v.name}${v.control ? ' (control)' : ''} ${v.share ?? '?'}%`).join(' | ')}`);
  for (const v of e.variations) {
    const said = v.changes.map(describeChange).filter((s): s is string => !!s);
    if (said.length) lines.push(`  ${v.name}: ${said.join('; ')}`);
  }
  return lines;
}

/** One store's result, as the tests pass prints it. */
export function describeObservation(o: AbObservation): string[] {
  const head = o.host.padEnd(28);
  const seen = o.toolsSeen.map((t) => TOOL_NAMES[t]).join(', ');
  switch (o.status) {
    case 'refused': return [`${head} refused (${o.reason}): not visited`];
    case 'error': return [`${head} failed: ${o.reason}`];
    case 'no-tool': return [`${head} no testing tool on the page`];
    case 'unreadable': return [`${head} ${seen || 'a testing tool'}: not read (${o.reason})`];
    case 'ok': {
      const r = o.reading!;
      const live = r.experiments.filter((e) => !e.preview).length;
      const preview = r.experiments.length - live;
      const traces = r.traces.length ? `; ${r.traces.length} earlier or paused test(s) still named in ${new Set(r.traces.map((t) => t.group)).size} group(s)` : '';
      const lines = [`${head} ${TOOL_NAMES[r.tool]}: ${live ? `${live} live test(s)` : 'nothing live'}${preview ? `, ${preview} in preview` : ''}${traces}`];
      for (const e of r.experiments) lines.push(...describeExperiment(e).map((l) => `    ${l}`));
      return lines;
    }
  }
}
