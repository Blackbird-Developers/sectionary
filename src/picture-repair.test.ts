// npm test: the page's picture and the blocks' own are made to agree (src/picture-repair.ts). Pictures drawn here,
// no browser and no network.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp, { type Sharp } from 'sharp';
import { cellDetail, emptier, repairNote, repairPictures, type RepairBlock } from './picture-repair.js';

const W = 720, BLOCK = 600;
let dir: string;
before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'picture-repair-')); });
after(async () => { await rm(dir, { recursive: true, force: true }); });

/** A stretch of page with things on it: the same `seed` draws the same picture. */
function filled(seed: number, width = W, height = BLOCK): Buffer {
  let s = seed;
  const next = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const shapes = Array.from({ length: 140 }, () => `<rect x="${Math.floor(next() * width)}" y="${Math.floor(next() * height)}" width="${20 + Math.floor(next() * 90)}" height="${12 + Math.floor(next() * 60)}" fill="rgb(${Math.floor(next() * 255)},${Math.floor(next() * 255)},${Math.floor(next() * 255)})"/>`);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${shapes.join('')}</svg>`);
}
/** The same stretch with nothing loaded: a heading's worth of words at the top, then empty cards. */
function empty(width = W, height = BLOCK): Buffer {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/><rect x="200" y="20" width="320" height="18" fill="#222"/><rect x="60" y="80" width="280" height="460" fill="#fff" stroke="#ddd"/><rect x="380" y="80" width="280" height="460" fill="#fff" stroke="#ddd"/></svg>`);
}
const jpeg = (svg: Buffer) => sharp(svg).jpeg({ quality: 85 }).toBuffer();

/** A page of blocks one under the other, and each block's own picture, on disk. `page[i]` and `own[i]` are what block i shows in each. */
async function made(name: string, page: Buffer[], own: Buffer[]): Promise<{ pagePath: string; blocks: RepairBlock[] }> {
  const pagePath = path.join(dir, `${name}.jpg`);
  await sharp({ create: { width: W, height: BLOCK * page.length, channels: 3, background: '#fff' } })
    .composite(await Promise.all(page.map(async (svg, i) => ({ input: await sharp(svg).png().toBuffer(), left: 0, top: i * BLOCK })))).jpeg({ quality: 85 }).toFile(pagePath);
  const blocks: RepairBlock[] = [];
  for (const [i, svg] of own.entries()) {
    const file = path.join(dir, `${name}-${i}.jpg`);
    await sharp(await jpeg(svg)).toFile(file);
    blocks.push({ ref: `b${i}`, path: file, left: 0, top: i * BLOCK, width: W, height: BLOCK });
  }
  return { pagePath, blocks };
}
/** How far two pictures of one size are apart, 0 to 255 on average. */
async function apart(a: Sharp, b: Sharp): Promise<number> {
  const [x, y] = await Promise.all([a.greyscale().raw().toBuffer(), b.greyscale().raw().toBuffer()]);
  assert.equal(x.length, y.length);
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += Math.abs(x[i] - y[i]);
  return sum / x.length;
}
const place = (pagePath: string, i: number) => sharp(pagePath).extract({ left: 0, top: i * BLOCK, width: W, height: BLOCK });

test('a block that is whole in its own picture and empty on the page is put on the page', async () => {
  const m = await made('page-empty', [filled(1), empty(), filled(3)], [filled(1), filled(2), filled(3)]);
  const before = await readFile(m.blocks[1].path);
  const r = await repairPictures({ ...m, scale: 1, quality: 85 });
  assert.deepEqual(r, { page: ['b1'], blocks: [] });
  assert.ok((await apart(place(m.pagePath, 1), sharp(m.blocks[1].path))) < 6, 'the page now shows the block');
  assert.ok((await apart(place(m.pagePath, 0), sharp(m.blocks[0].path))) < 6, 'and the others as before');
  assert.deepEqual(await readFile(m.blocks[1].path), before, 'the block itself is not touched');
  assert.equal(repairNote(r), "1 block place(s) on the page picture filled from the block's own");
});

test('and the other way: a block that is empty in its own picture and whole on the page is cut from the page', async () => {
  const m = await made('block-empty', [filled(1), filled(2)], [filled(1), empty()]);
  const page = await readFile(m.pagePath);
  const r = await repairPictures({ ...m, scale: 1, quality: 85 });
  assert.deepEqual(r, { page: [], blocks: ['b1'] });
  const meta = await sharp(m.blocks[1].path).metadata();
  assert.deepEqual([meta.width, meta.height, meta.format], [W, BLOCK, 'jpeg']);
  assert.ok((await apart(place(m.pagePath, 1), sharp(m.blocks[1].path))) < 6, 'the block now shows what the page does');
  assert.deepEqual(await readFile(m.pagePath), page, 'the page itself is not touched');
});

test('both ways on one page, and a repaired place is never where another block is cut from', async () => {
  const m = await made('both', [empty(), filled(2), filled(3)], [filled(1), empty(), filled(3)]);
  const r = await repairPictures({ ...m, scale: 1, quality: 85 });
  assert.deepEqual(r, { page: ['b0'], blocks: ['b1'] });
  assert.ok((await apart(place(m.pagePath, 0), sharp(await jpeg(filled(1))))) < 8);
  assert.ok((await apart(sharp(m.blocks[1].path), sharp(await jpeg(filled(2))))) < 8);
});

test('pictures that differ but are both whole stay as they are: a slider on another slide', async () => {
  const m = await made('other-slide', [filled(1), filled(7)], [filled(1), filled(8)]);
  const files = await Promise.all([m.pagePath, ...m.blocks.map((b) => b.path)].map((f) => readFile(f)));
  const r = await repairPictures({ ...m, scale: 1, quality: 85 });
  assert.deepEqual(r, { page: [], blocks: [] });
  assert.equal(repairNote(r), null);
  assert.deepEqual(await Promise.all([m.pagePath, ...m.blocks.map((b) => b.path)].map((f) => readFile(f))), files);
});

test('a block that is empty in both is left alone, and so is one the page has moved under', async () => {
  const m = await made('left-alone', [empty(), empty()], [empty(), filled(2)]);
  // The second block's own picture is whole, but it is no longer the size its place is: nothing is known about it.
  m.blocks[1].height = BLOCK - 40;
  assert.deepEqual(await repairPictures({ ...m, scale: 1, quality: 85 }), { page: [], blocks: [] });
  // Off the picture, a file that is not there, a page that is not there: nothing is repaired and nothing throws.
  const off = { ...m.blocks[0], top: BLOCK * 5 }, gone = { ...m.blocks[0], path: path.join(dir, 'gone.jpg') };
  assert.deepEqual(await repairPictures({ ...m, blocks: [off, gone], scale: 1, quality: 85 }), { page: [], blocks: [] });
  assert.deepEqual(await repairPictures({ pagePath: path.join(dir, 'no-page.jpg'), blocks: m.blocks, scale: 1, quality: 85 }), { page: [], blocks: [] });
});

test('a picture at double sharpness is placed by its CSS pixels', async () => {
  const m = await made('double', [filled(1), empty()], [filled(1), filled(2)]);
  const half = m.blocks.map((b) => ({ ...b, left: b.left / 2, top: b.top / 2, width: b.width / 2, height: b.height / 2 }));
  assert.deepEqual(await repairPictures({ pagePath: m.pagePath, blocks: half, scale: 2, quality: 85 }), { page: ['b1'], blocks: [] });
});

test('which picture is the emptier one is decided by cells, not by the whole', () => {
  const full = Array<number>(100).fill(9), bare = Array<number>(100).fill(0.2);
  assert.equal(emptier(full, bare), 'page');
  assert.equal(emptier(bare, full), 'block');
  assert.equal(emptier(full, full), null);
  assert.equal(emptier(bare, bare), null);
  // A tenth of the block empty on the page is under the share; a fifth is over it.
  const holes = (n: number) => full.map((v, i) => (i < n ? 0.2 : v));
  assert.equal(emptier(full, holes(10)), null);
  assert.equal(emptier(full, holes(20)), 'page');
  // Each is empty where the other is not: neither is the better one.
  assert.equal(emptier(holes(20), full.map((v, i) => (i >= 80 ? 0.2 : v))), null);
  assert.deepEqual(cellDetail({ data: Buffer.alloc(36 * 12, 200), width: 36, height: 12 }), Array(12).fill(0));
});
