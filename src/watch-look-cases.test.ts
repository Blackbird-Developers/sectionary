// Two made-up store homepages for Watch's known weak spots (fixtures/watch/cases/, BLIMP-91): a page with more sections
// than a look keeps, given a new banner at the top, and a banner whose title is not a heading, reworded. The no-change
// copies must stay quiet. The two edits are written as what Watch should do, marked todo until BLIMP-70 fixes the
// comparison: today each fails, and the todo keeps the failure on record without failing the suite. Served from this
// computer only; no store is contacted.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { CASES, answer, cases, checkCases } from './watch-look-cases.js';
import { summary, type StoreResult } from './watch-look-pages.js';

const html = (folder: string, file: string) => readFileSync(path.join(CASES, folder, file), 'utf8');
const VERSIONS = ['home.html', 'home-edited.html', 'home-copy.html'];

test('the two cases are labelled, made up, and built as their question needs', () => {
  const all = cases();
  assert.deepEqual(all.map((c) => [c.folder, c.ask]), [['lanternway', 'last-section'], ['brambleford', 'banner']]);
  for (const c of all) {
    assert.equal(c.simulated, true);
    assert.match(c.store, /\.example$/);
    assert.equal(c.edited.truth.length, 1, `${c.folder}: one real edit`);
    assert.deepEqual(c.copy.truth, [], `${c.folder}: the copy has none`);
  }
  // More sections than the 40 a look keeps, in every version; the edit adds exactly one, above the main banner.
  const sections = (f: string) => html('lanternway', f).match(/class="shopify-section/g)?.length ?? 0;
  for (const f of VERSIONS) assert.ok(sections(f) > 40, `lanternway ${f}: ${sections(f)} sections`);
  assert.equal(sections('home-edited.html'), sections('home.html') + 1);
  const edited = html('lanternway', 'home-edited.html');
  assert.ok(edited.indexOf('The winter studio is open on Saturdays') < edited.indexOf('Candles poured by hand'), 'the new banner is on top');
  // The banner's title is never a heading, in any version; the sections under it have headings.
  for (const f of VERSIONS) {
    const page = html('brambleford', f);
    const hero = page.slice(page.indexOf('class="section hero'), page.indexOf('<h2'));
    assert.doesNotMatch(hero, /<h[1-6]\b/, `brambleford ${f}: the banner has no heading`);
    assert.match(hero, /class="hero-title/);
    assert.ok((page.match(/<h2\b/g)?.length ?? 0) >= 3);
  }
});

let results: StoreResult[] = [];
const of = (folder: string) => {
  const r = results.find((x) => x.label.folder === folder);
  assert.ok(r, folder);
  return r;
};

before(async () => { results = await checkCases(); }, { timeout: 300_000 });

test('every version of both cases is captured as complete', () => {
  assert.equal(results.length, 2);
  for (const r of results) for (const [name, c] of Object.entries(r.captures)) assert.equal(c.outcome, 'complete', `${r.label.folder} ${name}`);
});

test('a look of the long page says it was cut at 40 sections; the shorter page is not cut (Buna, 22 Dec)', () => {
  for (const [name, c] of Object.entries(of('lanternway').captures)) {
    assert.ok(c.outcome === 'complete', `lanternway ${name}`);
    assert.equal(c.sections.length, 40, `lanternway ${name}: a look keeps 40`);
    assert.equal(c.sectionsCut, true, `lanternway ${name}`);
  }
  for (const [name, c] of Object.entries(of('brambleford').captures)) {
    assert.ok(c.outcome === 'complete', `brambleford ${name}`);
    assert.ok(c.sections.length < 40, `brambleford ${name}: ${c.sections.length} sections`);
    assert.equal('sectionsCut' in c, false, `brambleford ${name}`);
  }
});

test('the no-change copies give no finding', () => {
  for (const r of results) {
    const copy = r.pairs.find((p) => p.version === 'copy');
    assert.ok(copy?.ok, `${r.label.folder}, copy: ${copy && summary(copy)}`);
  }
});

test('a new banner on a page of more than 40 sections is told once, and no section is said removed', { todo: 'BLIMP-70: the section a look no longer keeps reads as removed' }, () => {
  const r = of('lanternway');
  const edited = r.pairs.find((p) => p.version === 'edited');
  assert.ok(edited);
  assert.equal(edited.findings.filter((f) => f.kind === 'section-removed').length, 0, answer(r, edited));
  assert.ok(edited.ok, summary(edited));
});

test('a banner with no heading whose words change is found or said to be unsure, never a quiet week', { todo: 'BLIMP-70: a banner title that is not a heading is not compared' }, () => {
  const r = of('brambleford');
  const edited = r.pairs.find((p) => p.version === 'edited');
  assert.ok(edited);
  assert.match(answer(r, edited), /^(found|unsure)/, answer(r, edited));
});
