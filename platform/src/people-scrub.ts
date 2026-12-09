// Shoppers' personal data at import (docs/SHOPPER-DATA.md, PD-02): reviews, testimonials and customer photo
// galleries are stored as a structural note, not as what the people in them wrote. Pure, so it is tested
// without a database; the rules themselves live in web/src/lib/people-data.ts, shared with the web app.
//
// At import the tagger has not run yet, so a block is a people section when its theme section name says so
// (review, testimonial, instagram...) or when the free rule tagger (rule-tagger.ts) would label it one from its
// name or its text ("based on 120 reviews", "write a review"). A block the AI tags as one later is scrubbed
// when its answer is stored (tagger-store.ts), and migration 0039 makes sure of it whatever writes the type.

import type { ManifestAbVersion, ManifestBlock, OutlineNode } from "../../web/src/contracts/manifest.js";
import { isPeopleType, peopleKind, scrubPeople, type PeopleBlockType } from "../../web/src/lib/people-data.ts";
import { labelBlock } from "./rule-tagger.js";

/** The people section a manifest block is, from what is known at import, or null. */
export function peopleKindAtImport(b: ManifestBlock, pageType: string, lastIndex: number): PeopleBlockType | null {
  const byName = peopleKind(null, b.typeHint);
  if (byName) return byName;
  const label = labelBlock({
    typeHint: b.typeHint, pageType, blockIndex: b.index, lastIndex, top: b.top, height: b.height, text: b.text ?? "",
    headline: b.headline || null, buttons: b.buttons, images: b.images, videos: b.videos,
  });
  return label && isPeopleType(label.blockType) ? label.blockType : null;
}

/** An outline with its words taken out (headings and buttons of a review list are reviewers' titles and names). */
export function wordless(nodes: OutlineNode[] | undefined): OutlineNode[] | undefined {
  if (!nodes) return nodes;
  return nodes.map((n) => {
    const rest = { ...n } as OutlineNode & { text?: string };
    delete rest.text;
    return { ...rest, ...(n.children ? { children: wordless(n.children) } : {}) } as OutlineNode;
  });
}

export type ScrubbedManifest = { blocks: ManifestBlock[]; abVersions: ManifestAbVersion[]; scrubbed: number };

/**
 * The manifest's blocks as they are stored: a people section's text becomes its structural note, its headline is
 * kept only when it is the store's own heading, and its outline loses its words. Its pictures of A/B test
 * versions lose their text the same way (owner's question 4). textLength stays what the page had: a number.
 */
export function scrubManifest(blocks: ManifestBlock[], abVersions: ManifestAbVersion[] | undefined, pageType: string, host: string): ScrubbedManifest {
  const last = new Map<string, number>();
  for (const b of blocks) last.set(b.viewport, Math.max(last.get(b.viewport) ?? 0, b.index));
  const notes = new Map<string, string>();
  let scrubbed = 0;
  const out = blocks.map((b) => {
    const kind = peopleKindAtImport(b, pageType, last.get(b.viewport) ?? b.index);
    if (!kind) return b;
    scrubbed++;
    const s = scrubPeople({ typeHint: b.typeHint, text: b.text ?? "", headline: b.headline, images: b.images, videos: b.videos, buttons: b.buttons, host }, kind);
    notes.set(`${b.viewport}:${b.ref}`, s.text);
    return { ...b, text: s.text, headline: s.headline, ...(b.outline ? { outline: wordless(b.outline) } : {}) };
  });
  const versions = (abVersions ?? []).map((v) => {
    const note = notes.get(`${v.viewport}:${v.ref}`);
    return note === undefined ? v : { ...v, text: note };
  });
  return { blocks: out, abVersions: versions, scrubbed };
}
