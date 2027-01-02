// npm test   (node:test via tsx)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { boxWithin, cellsDiffer, focusAround, focusOf, type Cells } from './ab-focus.js';

/** A grey JPEG with solid rectangles painted on it. */
async function picture(width: number, height: number, marks: { left: number; top: number; width: number; height: number; colour: [number, number, number] }[] = []): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3, 235);
  for (const m of marks) for (let y = m.top; y < m.top + m.height; y++) for (let x = m.left; x < m.left + m.width; x++) raw.set(m.colour, (y * width + x) * 3);
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}
const cells = (cols: number, rows: number, paint: (x: number, y: number) => number): Cells => {
  const data = Buffer.alloc(cols * rows * 3);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) data.fill(paint(x, y), (y * cols + x) * 3, (y * cols + x) * 3 + 3);
  return { cols, rows, data };
};

test('cells that differ from the first picture are boxed together, whichever version differs', () => {
  const a = cells(10, 10, () => 200);
  const b = cells(10, 10, (x, y) => (x === 2 && y === 3 ? 20 : 200));
  const c = cells(10, 10, (x, y) => (x === 6 && y === 7 ? 20 : 200));
  assert.deepEqual(cellsDiffer([a, b, c]), { box: { x: 2, y: 3, w: 5, h: 5 }, share: 0.02 });
  assert.deepEqual(cellsDiffer([a, a]), { box: null, share: 0 });
  assert.deepEqual(cellsDiffer([a]), { box: null, share: 0 });
});

test('a taller version differs where only it has rows, never everywhere', () => {
  const a = cells(10, 10, () => 200);
  const taller = cells(10, 14, () => 200);
  assert.deepEqual(cellsDiffer([a, taller]).box, { x: 0, y: 10, w: 10, h: 4 });
});

test('the part shown has room around the change, is wide enough to read, and is not taller than wide', () => {
  // A small button in a wide block: at least 45% of the width, and never flatter than 2.5 to 1.
  assert.deepEqual(focusAround({ left: 1000, top: 300, width: 120, height: 40 }, { width: 1440, height: 900 }), { left: 736, top: 191, width: 648, height: 259 });
  // A change down the whole of a tall block is shown from its top, as wide as it is tall.
  assert.deepEqual(focusAround({ left: 0, top: 0, width: 1440, height: 4000 }, { width: 1440, height: 4000 }), { left: 0, top: 0, width: 1440, height: 1440 });
  // Most of the picture anyway: not worth cutting.
  assert.equal(focusAround({ left: 0, top: 0, width: 1440, height: 700 }, { width: 1440, height: 800 }), null);
  // At the edge, the part stays inside the picture.
  assert.deepEqual(focusAround({ left: 1400, top: 860, width: 40, height: 40 }, { width: 1440, height: 900 }), { left: 792, top: 641, width: 648, height: 259 });
});

test('a box is cut to what a shorter picture holds', () => {
  assert.deepEqual(boxWithin({ left: 100, top: 700, width: 600, height: 400 }, { width: 1440, height: 900 }), { left: 100, top: 700, width: 600, height: 200 });
  assert.equal(boxWithin({ left: 100, top: 950, width: 600, height: 400 }, { width: 1440, height: 900 }), null);
});

test('two versions of a buy box that differ in one row are cut to that row', async () => {
  const row = { left: 900, top: 620, width: 400, height: 60 };
  const a = await picture(1440, 1600, [{ ...row, colour: [30, 120, 60] }]);
  const b = await picture(1440, 1600, [{ ...row, colour: [200, 40, 40] }]);
  const box = await focusOf([a, b]);
  assert.ok(box, 'a part is chosen');
  assert.ok(box.left <= row.left && box.left + box.width >= row.left + row.width, 'the row is inside it, across');
  assert.ok(box.top <= row.top && box.top + box.height >= row.top + row.height, 'and down');
  assert.ok(box.width * box.height < 1440 * 1600 * 0.2, 'and it is a small part of the block');
});

test('versions that look the same, or one picture alone, choose no part', async () => {
  const a = await picture(1440, 900, [{ left: 100, top: 100, width: 300, height: 80, colour: [30, 120, 60] }]);
  assert.equal(await focusOf([a, a]), null);
  assert.equal(await focusOf([a]), null);
  assert.equal(await focusOf([a, Buffer.from('not a picture')]), null);
});
