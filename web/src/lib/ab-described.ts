// What each A/B test version does, in plain words (docs/CONTRACTS.md, "What each version does"): the checks a
// description passes before the platform keeps it (platform/src/ab-describe.ts) and again before the app shows it
// (lib/ab-tests.ts). Claude is asked for plain words; this makes sure of it. No code, class name, selector or
// address: a sentence that reads as one is dropped, not mended. Colours only as #rrggbb, in their own list. Nothing
// too long. Pure, with no imports, so the platform can share it (server/ab-tests.test.ts).

export const DESCRIBED_LIMITS = { summary: 300, part: 120, change: 300, items: 10, colors: 6 } as const;

/**
 * The kinds of change (AbChange) the app can only name, such as "Restyles part of the page": a version with one of
 * them is described, and its description stands in for those notes. Text it shows as it is, with its description
 * beside it for where on the page the text is; another theme or template cannot be described, since the configuration
 * holds only its name.
 */
export const DESCRIBED_KINDS: ReadonlySet<string> = new Set(["script", "style", "hide", "image", "redirect", "other"]);

/** Structurally the contract's AbDescribedShown (contracts/api.ts). */
export type DescribedWords = { summary: string; items: { part: string; change: string; colors: string[] }[] };

/** A colour as #rrggbb in lower case; null for anything else. */
export function hexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value.trim().toLowerCase());
  if (!m) return null;
  return m[1].length === 3 ? `#${[...m[1]].map((c) => c + c).join("")}` : `#${m[1]}`;
}

/** Code, markup or a selector: braces, tags, arrows, the page's own objects, .class and #id, [attribute], BEM names. */
const CODE = new RegExp([
  "[{}]", "</?[a-z][^>]*>", "=>", "\\b(?:document|window|console)\\.", "\\bclassList\\b", "\\bquerySelector", "\\bgetElement",
  "\\bfunction\\s*\\(", "!important", "\\b[\\w-]+__[\\w-]+", "\\b[a-z]+(?:-[a-z0-9]+){3,}\\b", "(?:^|[\\s(\"“])[.#][a-z_][\\w-]*",
  "\\[[\\w-]+(?:[~|^$*]?=[^\\]]*)?\\]", "::?(?:hover|before|after|nth-child|not)\\b",
].join("|"), "i");

/** A web address, a file or a path of the store's. */
const ADDRESS = /\b(?:https?:\/\/|www\.)\S|\b[\w-]+\.(?:com|net|org|io|co|shop|store|app|dev|uk|de|fr|eu|au|ca|us|js|css|png|jpe?g|webp|gif|svg|liquid|json)\b|(?:^|\s)\/[\w-]+\/[\w./-]*/i;

const HEX = /\s*\(?\s*#(?:[0-9a-f]{6}|[0-9a-f]{3})\b\s*\)?/gi;

/** Cut at a word, with an ellipsis, when longer than `max`. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}

/**
 * Plain words: one line, any hex colour taken out of the words and returned apart, cut at `max`. Null when what is
 * left reads as code or an address, or is not a string.
 */
export function plainWords(value: unknown, max: number): { text: string; colors: string[] } | null {
  if (typeof value !== "string") return null;
  const colors: string[] = [];
  const words = value.replace(HEX, (m) => {
    const c = hexColor(m.replace(/[()\s]/g, ""));
    if (c) colors.push(c);
    return " ";
  });
  // Checked before the spaces are tidied, which would join " .class" to the word before it.
  if (CODE.test(words) || ADDRESS.test(words)) return null;
  return { text: clip(words.replace(/\s+/g, " ").replace(/\s+([,.;:])/g, "$1").trim(), max), colors };
}

/**
 * A description as it may be kept and shown: its summary and its items, each checked. An item whose words read as
 * code or an address is dropped; a summary that does is left empty. Null when nothing is left, or when the value
 * is not a description at all.
 */
export function cleanDescribed(value: unknown): DescribedWords | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const summary = plainWords(v.summary, DESCRIBED_LIMITS.summary)?.text ?? "";
  const items: DescribedWords["items"] = [];
  for (const raw of Array.isArray(v.items) ? v.items : []) {
    if (items.length >= DESCRIBED_LIMITS.items) break;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const r = raw as Record<string, unknown>;
    const part = plainWords(r.part, DESCRIBED_LIMITS.part), change = plainWords(r.change, DESCRIBED_LIMITS.change);
    if (!part?.text || !change?.text) continue;
    const listed = (Array.isArray(r.colors) ? r.colors : []).map(hexColor);
    const colors = [...new Set([...listed, ...part.colors, ...change.colors].filter((c): c is string => !!c))].slice(0, DESCRIBED_LIMITS.colors);
    items.push({ part: part.text, change: change.text, colors });
  }
  return summary || items.length ? { summary, items } : null;
}
