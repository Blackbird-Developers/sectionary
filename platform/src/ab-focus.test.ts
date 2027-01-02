// npm test   (node:test via tsx)
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { cutGroup, groupShots, keyOf, parseArgs, skipWhy, type ShotRow } from "./ab-focus.ts";

const shot = (block: string, test: string, variation: string, key = `https://cdn.example/shop.com/home/versions/${block}-${test}-${variation}.webp`): ShotRow =>
  ({ block_id: block, host: "shop.com", tool: "intelligems", experiment_tool_id: test, variation_tool_id: variation, image_key: key, thumbnail_key: key.replace(/\.webp$/, "_thumb.webp") });

test("shots are grouped by test and block", () => {
  const groups = groupShots([shot("b1", "t1", "a"), shot("b1", "t1", "b"), shot("b2", "t1", "a"), shot("b1", "t2", "a")]);
  assert.deepEqual(groups.map((g) => [g.block, g.test, g.shots.length]), [["b1", "t1", 2], ["b2", "t1", 1], ["b1", "t2", 1]]);
});

test("a group with one picture, a sliced picture or no small picture is left", () => {
  const [pair, single] = groupShots([shot("b1", "t1", "a"), shot("b1", "t1", "b"), shot("b2", "t1", "a")]);
  assert.equal(skipWhy(pair), null);
  assert.equal(skipWhy(single), "one picture");
  assert.equal(skipWhy(groupShots([shot("b1", "t1", "a", "https://cdn.example/x_s000.webp"), shot("b1", "t1", "b")])[0]), "a picture cut into slices");
  assert.equal(skipWhy(groupShots([{ ...shot("b1", "t1", "a"), thumbnail_key: null }, shot("b1", "t1", "b")])[0]), "no small picture to replace");
});

test("a stored address becomes its key in our bucket, and another site's is refused", () => {
  assert.equal(keyOf("https://cdn.example/shop.com/home/x_thumb.webp", "https://cdn.example/"), "shop.com/home/x_thumb.webp");
  assert.equal(keyOf("/shop.com/home/x_thumb.webp", null), "shop.com/home/x_thumb.webp");
  assert.equal(keyOf("https://elsewhere.example/x_thumb.webp", "https://cdn.example"), null);
});

test("each version's small picture is made again from the part where the versions differ", async () => {
  const webp = async (colour: [number, number, number]) => {
    const raw = Buffer.alloc(1440 * 1600 * 3, 235);
    for (let y = 620; y < 680; y++) for (let x = 900; x < 1300; x++) raw.set(colour, (y * 1440 + x) * 3);
    return sharp(raw, { raw: { width: 1440, height: 1600, channels: 3 } }).webp({ quality: 90 }).toBuffer();
  };
  const [g] = groupShots([shot("b1", "t1", "a"), shot("b1", "t1", "b")]);
  const stored = new Map([[g.shots[0].image_key, await webp([20, 230, 20])], [g.shots[1].image_key, await webp([230, 20, 20])]]);
  const cut = await cutGroup(g, async (address) => stored.get(address)!);
  assert.ok(cut);
  assert.ok(cut.box.width < 1440 && cut.box.height < 800);
  assert.equal(cut.thumbs.length, 2);
  for (const t of cut.thumbs) {
    const m = await sharp(t.body).metadata();
    assert.equal(m.format, "webp");
    assert.ok(m.width! <= 600 && m.height! < m.width!, "a wide part of the block, not the block from its top");
  }
  assert.equal(await cutGroup(g, async () => stored.get(g.shots[0].image_key)!), null, "the same picture twice: nothing to cut to");
});

test("the options", () => {
  assert.deepEqual(parseArgs([]), { host: null, write: false });
  assert.deepEqual(parseArgs(["--host", "https://www.Gruns.co/", "--write"]), { host: "gruns.co", write: true });
  assert.throws(() => parseArgs(["--force"]), /Unknown option/);
});
