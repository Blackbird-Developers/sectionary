// Checking the people blur by eye (docs/SHOPPER-DATA.md, PD-06): each page is captured twice, as the crawl captures
// it with the people blurred (src/people-blur.ts) and once more with --no-blur-people, and a page shows every block
// side by side: the original, the blurred picture, and the text the importer would store for it (a layout note for
// reviews, testimonials and customer galleries, platform/src/people-scrub.ts). Reviews and customer blocks come first,
// each with four questions to score (a name readable? a face visible? the layout still clear? a child shown?), kept in the browser
// and downloadable as a CSV: the staff pilot's sheet.
//
//   npm run blur-check -- https://nativepet.com/products/cat-hairball
//   npm run blur-check -- <url> [<url> ...] [--only desktop|mobile] [--out _tmp/blur-check]
//
// Then open <out>/compare.html in a browser. Nothing is imported and nothing leaves this machine: the captures stay in
// <out> (git-ignored under _tmp/). The two visits go through the crawler's own rules (robots.txt, the block list, one
// request a second per host), so a page costs the store two visits.
//
// It reads the importer's scrub from platform/, so it needs platform's packages (npm ci in platform/) and stays out of
// the crawler's type check (tsconfig.json), which runs without them; web/scripts/people-acceptance.mts covers that code.

import { spawnSync } from 'node:child_process';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Manifest, ManifestBlock } from '../web/src/contracts/manifest.js';
import { isLayoutNote } from '../web/src/lib/people-data.js';
import { scrubManifest } from '../platform/src/people-scrub.js';

const argv = process.argv.slice(2);
const flag = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const out = path.resolve(flag('out') ?? '_tmp/blur-check');
const only = flag('only');
const urls = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--out' && argv[i - 1] !== '--only');
if (!urls.length) {
  console.log('Usage: npm run blur-check -- <url> [<url> ...] [--only desktop|mobile] [--out _tmp/blur-check]');
  process.exit(1);
}

function capture(dir: string, extra: string[]): void {
  console.log(`\n== ${extra.length ? 'without blur (the original)' : 'with the people blurred'} -> ${path.relative(process.cwd(), dir)}`);
  const r = spawnSync(process.execPath, ['scripts/with-dns-pool.mjs', 'src/capture.ts', ...urls, '--out', dir, ...(only ? ['--only', only] : []), ...extra], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`capture exited with ${r.status}`);
}

async function manifestsUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) found.push(...(await manifestsUnder(p)));
    else if (e.name === 'manifest.json') found.push(p);
  }
  return found.sort();
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const rel = (p: string) => path.relative(out, p).split(path.sep).join('/');

async function main(): Promise<void> {
  await rm(out, { recursive: true, force: true });
  const blurredDir = path.join(out, 'blurred');
  const originalDir = path.join(out, 'original');
  capture(blurredDir, []);
  capture(originalDir, ['--no-blur-people']);

  const sections: string[] = [];
  let people = 0, total = 0;
  for (const mPath of await manifestsUnder(blurredDir)) {
    const m = JSON.parse(await readFile(mPath, 'utf8')) as Manifest;
    const pageDir = path.dirname(mPath);
    const twinDir = path.join(originalDir, path.relative(blurredDir, pageDir));
    const twin = JSON.parse(await readFile(path.join(twinDir, 'manifest.json'), 'utf8').catch(() => 'null')) as Manifest | null;
    const scrub = scrubManifest(m.blocks, m.abVersions, m.page.type, m.site.host.toLowerCase());
    const rows = m.blocks.map((b, i) => ({ b, stored: scrub.blocks[i], person: isLayoutNote(scrub.blocks[i].text) && scrub.blocks[i].text !== b.text }));
    rows.sort((x, y) => Number(y.person) - Number(x.person) || (x.b.viewport < y.b.viewport ? -1 : x.b.viewport > y.b.viewport ? 1 : x.b.index - y.b.index));
    const findTwin = (b: ManifestBlock) => twin?.blocks.find((t) => t.viewport === b.viewport && t.file === b.file) ?? twin?.blocks.find((t) => t.viewport === b.viewport && t.index === b.index);
    const blockRows = rows.map(({ b, stored, person }) => {
      total++;
      if (person) people++;
      const t = findTwin(b);
      const key = `${m.site.host}|${m.page.url}|${b.viewport}|${b.index}`;
      const img = (dir: string, file: string | null | undefined) => file ? `<img loading="lazy" src="${esc(rel(path.join(dir, file)))}">` : '<i>no picture</i>';
      const score = person ? `<div class="score" data-key="${esc(key)}">${[['name', 'A name or handle readable?'], ['face', 'A face visible?'], ['layout', 'Layout still clear?'], ['child', 'A child shown?']]
        .map(([k, q]) => `<span>${q} <label><input type="radio" name="${esc(key)}|${k}" value="yes">yes</label><label><input type="radio" name="${esc(key)}|${k}" value="no">no</label></span>`).join('')}</div>` : '';
      return `<div class="row${person ? ' person' : ''}">
  <div class="meta"><b>${b.viewport[0]}-${String(b.index).padStart(2, '0')}</b> ${esc(b.typeHint)} ${person ? '<em>reviews or customers</em>' : ''}</div>
  <div class="pair"><figure>${img(twinDir, t?.file)}<figcaption>original</figcaption></figure><figure>${img(pageDir, b.file)}<figcaption>blurred</figcaption></figure></div>
  <div class="text"><div><small>stored text</small> ${person ? `<code>${esc(stored.text)}</code>` : `<span class="as">as captured:</span> ${esc(b.text.slice(0, 220))}${b.text.length > 220 ? '…' : ''}`}</div>
  ${person ? `<div><small>headline</small> ${stored.headline ? esc(stored.headline) : '<span class="as">dropped</span>'}${b.headline && b.headline !== stored.headline ? ` <span class="as">(page had: ${esc(b.headline)})</span>` : ''}</div>` : ''}</div>
  ${score}
</div>`;
    });
    const full = (['desktop', 'mobile'] as const).filter((v) => m.viewports[v] && 'file' in m.viewports[v]!).map((v) => {
      const file = (m.viewports[v] as { file: string }).file;
      return `<a href="${esc(rel(path.join(twinDir, file)))}">${v} full page, original</a> · <a href="${esc(rel(path.join(pageDir, file)))}">${v} full page, blurred</a>`;
    }).join('<br>');
    sections.push(`<section><h2>${esc(m.site.host)} <small>${esc(m.page.url)}</small></h2><p>${full}</p><p>${scrub.scrubbed} block(s) stored as a layout note.</p>${blockRows.join('\n')}</section>`);
  }

  const html = `<!doctype html><meta charset="utf-8"><title>Blur check</title>
<style>
body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#222}h2 small{font-weight:normal;color:#777;font-size:13px}
.row{border-top:1px solid #ddd;padding:14px 0}.row.person{background:#fff8ec}.meta em{background:#f0a020;color:#fff;font-style:normal;padding:1px 6px;border-radius:4px;font-size:12px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:8px 0}figure{margin:0}figure img{width:100%;border:1px solid #ccc;max-height:900px;object-fit:contain;object-position:top;background:#f4f4f4}
figcaption,small,.as{color:#777;font-size:12px}code{white-space:pre-wrap;background:#eef;padding:2px 4px}.score span{margin-right:18px}.score label{margin-left:6px}
#bar{position:sticky;top:0;background:#fff;padding:8px 0;border-bottom:2px solid #222;z-index:1}
</style>
<div id="bar"><b>Blur check</b> · ${people} of ${total} blocks are reviews or customer sections (shown first, highlighted) · <span id="count"></span>
<button id="dl">Download scores (CSV)</button></div>
${sections.join('\n')}
<script>
const KEY='blur-check-scores';const saved=JSON.parse(localStorage.getItem(KEY)||'{}');
for(const i of document.querySelectorAll('input[type=radio]')){if(saved[i.name]===i.value)i.checked=true;i.addEventListener('change',()=>{saved[i.name]=i.value;localStorage.setItem(KEY,JSON.stringify(saved));count()})}
function count(){const n=document.querySelectorAll('.score').length;const done=[...document.querySelectorAll('.score')].filter(s=>s.querySelectorAll('input:checked').length===4).length;document.getElementById('count').textContent=done+' of '+n+' scored'}
count();
document.getElementById('dl').onclick=()=>{const rows=[['store','page','viewport','block','name_readable','face_visible','layout_clear','child_shown']];
for(const s of document.querySelectorAll('.score')){const k=s.dataset.key;const v=q=>saved[k+'|'+q]||'';rows.push([...k.split('|'),v('name'),v('face'),v('layout'),v('child')])}
const csv=rows.map(r=>r.map(x=>'"'+String(x).replace(/"/g,'""')+'"').join(',')).join('\\n');
const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='blur-scores.csv';a.click()};
</script>`;
  const page = path.join(out, 'compare.html');
  await writeFile(page, html);
  console.log(`\nWrote ${path.relative(process.cwd(), page)}: ${total} blocks, ${people} reviews or customer sections. Open it in a browser.`);
}

await main();
