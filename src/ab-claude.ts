// Claude looks at a reviewer's pictures for ab-capture --asked (Ben, 14 Dec 2026). On /review/ab a person who answers
// "Can picture" may add their own screenshots of each version (web/src/lib/ab-review.ts AbPicture). With them, and
// only then, the pinned visit (src/ab-pin-visit.ts) asks Claude two things:
//
//   findPart  when the reviewer clicked no part and Blimp's reading saw none change: which of Blimp's pictures of the
//             page's parts, in the version that changes, shows what the reviewer's pictures show.
//   check     once Blimp has its pictures of each version: whether they show what the reviewer's pictures show. On
//             "no-match" nothing is kept, and the card says so, so a wrong part is never pictured for the wall.
//
// Both run only with ANTHROPIC_API_KEY set (in AWS: the crawler's secret, as ab-describe's), and never with
// --no-claude. A failed call (a network error, a picture Claude cannot read) is never a verdict: findPart then finds
// nothing and check says nothing, and the run goes on as without pictures.
//
// Model: AB_CLAUDE_MODEL, else claude-opus-5-5.

import { readFile, stat } from 'node:fs/promises';
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';

/** A picture on disk: the reviewer's (downloaded from the bucket) or Blimp's (in the page's folder). */
export type PictureFile = { label: string; file: string };

export type FindPartInput = { test: string; idea: string | null; reviewer: PictureFile[]; candidates: (PictureFile & { ref: string })[] };
export type FindPart = (input: FindPartInput) => Promise<{ ref: string | null; reason: string } | null>;

export type CheckInput = { test: string; idea: string | null; versions: { name: string; reviewer: PictureFile[]; blimp: PictureFile | null }[] };
export type CheckPictures = (input: CheckInput) => Promise<{ match: boolean; reason: string } | null>;

/** Handed to the pinned visit (src/ab-pin-visit.ts PinAsk.claude); tests hand in their own. */
export type ClaudeLooks = { findPart?: FindPart; check?: CheckPictures };

/** Claude reads pictures up to 5 MB each; larger ones are left out (and a call with none left is not made). */
const MAX_BYTES = 4_500_000;
/** At most this many of Blimp's parts are shown to find the reviewer's. */
export const FIND_CANDIDATES = 12;

const TYPES: Record<string, 'image/png' | 'image/jpeg' | 'image/webp'> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

async function image(p: PictureFile): Promise<Anthropic.Messages.ImageBlockParam | null> {
  const type = TYPES[p.file.split('.').pop()?.toLowerCase() ?? ''];
  if (!type) return null;
  const size = await stat(p.file).then((s) => s.size, () => 0);
  if (!size || size > MAX_BYTES) return null;
  return { type: 'image', source: { type: 'base64', media_type: type, data: (await readFile(p.file)).toString('base64') } };
}

/** Each picture with its label before it, leaving out the ones Claude cannot be sent. */
async function pictures(list: PictureFile[]): Promise<Anthropic.Messages.ContentBlockParam[]> {
  const out: Anthropic.Messages.ContentBlockParam[] = [];
  for (const p of list) {
    const img = await image(p);
    if (img) out.push({ type: 'text', text: p.label }, img);
  }
  return out;
}

const SYSTEM = `You help a crawler take pictures of A/B tests on online stores. A person looked at a test's versions in their browser and took screenshots of where the test changes the page. The crawler took its own pictures of the page's parts (sections) in each version. You compare them. Look at what the pictures show (headings, buttons, products, layout, colours), not at their size, crop or quality: the person's screenshots may show more or less of the page, at another width. Answer only from what you see.`;

const FIND = jsonSchemaOutputFormat({
  type: 'object',
  properties: {
    part: { type: 'integer', description: "The number of the crawler's part that shows what the person's screenshots show; 0 when none does." },
    reason: { type: 'string', description: 'One short sentence: what you matched on, or why none matches.' },
  },
  required: ['part', 'reason'],
  additionalProperties: false,
} as const);

const CHECK = jsonSchemaOutputFormat({
  type: 'object',
  properties: {
    match: { type: 'boolean', description: "True when the crawler's picture of each version shows what the person's screenshots of that version show." },
    reason: { type: 'string', description: 'One short sentence: what matches, or what differs.' },
  },
  required: ['match', 'reason'],
  additionalProperties: false,
} as const);

async function ask<T>(client: Anthropic, model: string, content: Anthropic.Messages.ContentBlockParam[], format: { parse: (text: string) => T }): Promise<T | null> {
  const response = await client.messages.create({
    model,
    max_tokens: 4_000,
    system: SYSTEM,
    messages: [{ role: 'user', content }],
    output_config: { effort: 'medium', format: format as never },
  });
  if (response.stop_reason === 'refusal') return null;
  const text = response.content.filter((b): b is Anthropic.Messages.TextBlock => b.type === 'text').map((b) => b.text).join('');
  return format.parse(text);
}

const about = (test: string, idea: string | null) => `The test: ${test}.${idea ? ` What it changes, as its configuration says: ${idea}` : ''}`;

/** The looks that ask Claude; null without a key or with --no-claude. */
export function claudeLooks(env: NodeJS.ProcessEnv = process.env): ClaudeLooks | null {
  const key = env.ANTHROPIC_API_KEY?.trim();
  if (!key) return null;
  const client = new Anthropic({ apiKey: key, maxRetries: 2, timeout: 120_000 });
  const model = env.AB_CLAUDE_MODEL?.trim() || 'claude-opus-5-5';
  const quiet = <A, R>(f: (a: A) => Promise<R | null>) => async (a: A): Promise<R | null> => {
    try {
      return await f(a);
    } catch (e) {
      console.log(`  Claude could not look: ${(e as Error).message.split('\n')[0].slice(0, 200)}`);
      return null;
    }
  };
  return {
    findPart: quiet(async (input: FindPartInput) => {
      const theirs = await pictures(input.reviewer.map((p) => ({ ...p, label: `The person's screenshot: ${p.label}` })));
      const shown = input.candidates.slice(0, FIND_CANDIDATES);
      const ours = await pictures(shown.map((c, i) => ({ ...c, label: `Crawler's part ${i + 1}` })));
      if (!theirs.length || !ours.length) return null;
      const out = await ask(client, model, [
        { type: 'text', text: `${about(input.test, input.idea)}\n\nFirst the person's screenshots, then the crawler's pictures of the page's parts, numbered. Which part shows what the screenshots show?` },
        ...theirs, ...ours,
      ], FIND);
      if (!out) return null;
      const ref = out.part >= 1 && out.part <= shown.length ? shown[out.part - 1].ref : null;
      return { ref, reason: out.reason };
    }),
    check: quiet(async (input: CheckInput) => {
      const content: Anthropic.Messages.ContentBlockParam[] = [{ type: 'text', text: `${about(input.test, input.idea)}\n\nFor each version, the person's screenshots and then the crawler's picture of the part the test changes. Do the crawler's pictures show what the person's show, version by version?` }];
      let theirs = 0, ours = 0;
      for (const v of input.versions) {
        const mine = await pictures(v.reviewer.map((p) => ({ ...p, label: `Version "${v.name}", the person's screenshot` })));
        const blimp = v.blimp ? await pictures([{ ...v.blimp, label: `Version "${v.name}", the crawler's picture` }]) : [];
        theirs += mine.length / 2;
        ours += blimp.length / 2;
        content.push(...mine, ...blimp);
      }
      if (!theirs || !ours) return null;
      return ask(client, model, content, CHECK);
    }),
  };
}
