// A/B test tracking (A/B test tracking brief): what is shared by every tool's reader.
//
//   * which testing tools a page loads, known by the address their script comes from
//   * where a tool's script reports a visit, which our browser never lets through (src/ab-guard.ts)
//   * secrets stripped from a configuration before anything keeps it
//   * one hash per configuration, so passes can tell "changed" from "the same"
//   * a JavaScript string literal turned back into its text, which is how tools embed
//     their configuration in a script
//
// Each tool's reader (src/ab-intelligems.ts is the only one so far) turns that tool's
// configuration into the shapes of web/src/contracts/ab-tests.ts.
import { createHash } from 'node:crypto';
import type { AbToolName } from '../web/src/contracts/ab-tests.js';

/**
 * Testing tools, by the host their script loads from. Script hosts rather than any
 * mention in the page, so a blog post about Optimizely is not counted as Optimizely.
 * Only Intelligems is read; the others are recorded as seen, so the report can say
 * which tool to read next (brief, order of work step 4).
 */
export const TESTING_TOOLS: Array<[AbToolName, RegExp]> = [
  ['intelligems', /\/\/cdn\.intelligems\.io\//i],
  ['optimizely', /\/\/cdn\.optimizely\.com\/|\/\/[a-z0-9.-]*\.optimizely\.com\/js\//i],
  ['vwo', /\/\/dev\.visualwebsiteoptimizer\.com\/|\/\/[a-z0-9.-]*\.vwo\.com\/|_vwo_code/i],
  ['convert', /\/\/cdn-\d+\.convertexperiments\.com\//i],
  ['ab-tasty', /\/\/try\.abtasty\.com\//i],
  ['kameleoon', /\/\/[a-z0-9.-]*\.kameleoon\.(?:eu|io|com)\//i],
  ['dynamic-yield', /\/\/cdn(?:-eu)?\.dynamicyield\.com\//i],
  ['monetate', /\/\/[a-z0-9.-]*\.monetate\.net\//i],
];

/** The testing tools a page's HTML loads, in the order of TESTING_TOOLS. Addresses inside JSON (https:\/\/…) count too. */
export function testingToolsIn(html: string): AbToolName[] {
  const text = html.replace(/\\\//g, '/');
  return TESTING_TOOLS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

/**
 * Where a testing tool's script, run by a store's page in our browser, reports the visit: Intelligems sends its
 * page views and group assignments here (docs/AB-PINNING.md). src/ab-guard.ts stops these in every browser that
 * opens a store's page, so a capture never counts in a store's test. Host and the start of the path only: the
 * tool's script, its settings and what it puts on the page still load, so the page looks as it does for a shopper.
 */
export const TEST_REPORT_ADDRESSES: readonly string[] = ['api.intelligems.io/v3/track'];

/** True for a request that reports a visit to a testing tool (TEST_REPORT_ADDRESSES). */
export function isTestReport(u: URL): boolean {
  const target = u.hostname + u.pathname;
  return TEST_REPORT_ADDRESSES.some((a) => target.startsWith(a));
}

const isTrue = (v: unknown) => v === true || v === 1 || (typeof v === 'string' && /^(?:true|1)$/i.test(v.trim()));

/**
 * What a report of a visit says about preview (AB-09, docs/AB-PINNING.md): in preview mode Intelligems marks what it
 * reports with `preview: "true"`. Read from the report's body (JSON, or a form) and its address, as the guard stopped
 * it; never sent.
 *   preview      it carries the mark, and every copy of it says true
 *   not-preview  it carries the mark, and a copy says false: the tool counted the visit as a shopper's
 *   no-mark      readable (JSON or a form), with no preview field anywhere: perhaps another kind of report
 *   unreadable   a body that is neither JSON nor a form
 *   no-body      no body the browser could hand over, and no mark in the address
 * Only `preview` is a preview's (previewMarked); the others say why not, for the log (Ben, 9 Dec 2026).
 */
export type PreviewMark = 'preview' | 'not-preview' | 'no-mark' | 'unreadable' | 'no-body';

/** Whether a report of a visit says the visit was a preview: previewMarkOf says `preview`. */
export const previewMarked = (body: string | null | undefined, url?: string): boolean => previewMarkOf(body, url) === 'preview';

export function previewMarkOf(body: string | null | undefined, url?: string): PreviewMark {
  const found: unknown[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > 6 || v === null || v === undefined) return;
    if (typeof v === 'string') {
      // A payload sent as a JSON string inside JSON.
      const t = v.trim();
      if (/^[[{]/.test(t)) {
        try {
          walk(JSON.parse(t), depth + 1);
        } catch {
          // plain text
        }
      }
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k.toLowerCase() === 'preview') found.push(x);
        else walk(x, depth + 1);
      }
    }
  };
  const text = (body ?? '').trim();
  let readable = false;
  if (text) {
    try {
      walk(JSON.parse(text), 0);
      readable = true;
    } catch {
      // not JSON
    }
    if (!readable && FORM.test(text)) {
      readable = true;
      found.push(...new URLSearchParams(text).getAll('preview'));
    }
  }
  if (url) {
    try {
      found.push(...new URL(url).searchParams.getAll('preview'));
    } catch {
      // not an address
    }
  }
  if (found.length) return found.every(isTrue) ? 'preview' : 'not-preview';
  if (!text) return 'no-body';
  return readable ? 'no-mark' : 'unreadable';
}

/** A body sent as a form: it holds a name=value pair. */
const FORM = /(?:^|&)[\w.%[\]-]+=/;
/** The fields that name the kind of event a report is, and what such a name may look like. */
const EVENT_KEY = /^(?:event_?type|event|type)$/i;
const EVENT_NAME = /^[\w.:-]{1,40}$/;

/**
 * The kinds of event a report names (eventType, event_type, event, type: at most five), so the log can tell one kind
 * of report from another. Nothing else is ever read out of a report.
 */
export function reportEvents(body: string | null | undefined): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, depth: number): void => {
    if (depth > 6 || out.size >= 5 || v === null || v === undefined) return;
    if (typeof v === 'string') {
      const t = v.trim();
      if (/^[[{]/.test(t)) {
        try {
          walk(JSON.parse(t), depth + 1);
        } catch {
          // plain text
        }
      }
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (EVENT_KEY.test(k) && typeof x === 'string' && EVENT_NAME.test(x)) out.add(x);
        else walk(x, depth + 1);
      }
    }
  };
  const text = (body ?? '').trim();
  if (!text) return [];
  try {
    walk(JSON.parse(text), 0);
  } catch {
    if (FORM.test(text)) for (const [k, x] of new URLSearchParams(text)) if (EVENT_KEY.test(k) && EVENT_NAME.test(x)) out.add(x);
  }
  return [...out].slice(0, 5);
}

/**
 * The two address parameters that hold a browser in one version of an Intelligems test, both always together
 * (src/ab-pin.ts pinUrl): `ig-preview` puts the browser in preview mode, `igTg` picks the version. `igTg` alone
 * forces the version without the preview mark, so it would count as a real visitor: never used (docs/AB-PINNING.md).
 */
export const PIN_PREVIEW_PARAM = 'ig-preview';
export const PIN_VERSION_PARAM = 'igTg';

/**
 * Where Intelligems' preview widget may sit on a page opened in preview mode. Hidden (display: none) before any
 * picture of a pinned version; one that will not hide stops pinning. Our best reading of the names the widget goes
 * by, not yet checked against the script's own (docs/AB-PINNING.md, "Still open"). The first real run (9 Dec 2026)
 * found no widget at all on the stores it visited, so a page with none is clean; a bar under a name not listed here
 * is caught as something named like it that the capture's own page did not have (src/ab-pin-visit.ts).
 */
export const PREVIEW_WIDGET_SELECTORS: readonly string[] = [
  '[id^="ig-preview"]', '[class^="ig-preview"]', '[class*=" ig-preview"]', '[id^="igPreview"]', '[class^="igPreview"]',
  '[id*="intelligems-preview" i]', '[class*="intelligems-preview" i]', 'iframe[src*="intelligems.io"][src*="preview" i]',
];

/** Property names whose values are secrets wherever they appear. */
const SECRET_KEY = /token|secret|password|passwd|api[-_]?key|access[-_]?key|private[-_]?key|credential|signature/i;
/** Values that look like a credential whatever they are called: Shopify, Stripe, AWS and Google keys, JWTs, bearer headers. */
const SECRET_VALUE = /\bshp(?:at|ca|pa|ss|ua)_[A-Za-z0-9]{16,}|\b[rsp]k_(?:live|test)_[A-Za-z0-9]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{35}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._~+/-]{16,}/g;
export const REDACTED = '[redacted]';

/**
 * A configuration with every secret taken out (brief, rules: "Strip secrets before
 * storing"). Properties named like a secret are dropped, and their values are blanked
 * wherever else they turn up (a token copied into a script, say); values shaped like a
 * known kind of key are blanked too. Intelligems publishes the store's storefront
 * access token to every visitor by design; we have no reason to keep it and never use it.
 */
export function stripSecrets<T>(config: T): T {
  const found = new Set<string>();
  const drop = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(drop);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) {
        if (SECRET_KEY.test(k)) {
          if (typeof val === 'string' && val.length >= 8) found.add(val);
          continue;
        }
        out[k] = drop(val);
      }
      return out;
    }
    return v;
  };
  const blank = (v: unknown): unknown => {
    if (typeof v === 'string') {
      let s = v.replace(SECRET_VALUE, REDACTED);
      for (const secret of found) s = s.split(secret).join(REDACTED);
      return s;
    }
    if (Array.isArray(v)) return v.map(blank);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, blank(val)]));
    return v;
  };
  return blank(drop(config)) as T;
}

/** JSON with object keys sorted, so the same configuration always hashes the same. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

export function configHash(config: unknown): string {
  return createHash('sha256').update(canonicalJson(config)).digest('hex');
}

/**
 * The text of a JavaScript string literal from its source: `raw` is what sits between
 * the quotes (or backticks) in the script. Only escapes are undone; nothing is run.
 * Returns null for a template literal with a ${...} in it, which is code, not text.
 */
export function cookStringLiteral(raw: string, quote: '`' | "'" | '"'): string | null {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote === '`' && c === '$' && raw[i + 1] === '{') return null;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = raw[++i];
    switch (n) {
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case '0': out += '\0'; break;
      case 'x': out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 3), 16)); i += 2; break;
      case 'u':
        if (raw[i + 1] === '{') {
          const end = raw.indexOf('}', i);
          out += String.fromCodePoint(parseInt(raw.slice(i + 2, end), 16));
          i = end;
        } else {
          out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16));
          i += 4;
        }
        break;
      case '\r': if (raw[i + 1] === '\n') i++; break; // a line continuation
      case '\n': break;
      default: out += n ?? '';
    }
  }
  return out;
}

/** Where a string literal that opens at `open` (the index of its quote) ends: the index of the closing quote, or -1. */
export function literalEnd(src: string, open: number): number {
  const quote = src[open];
  for (let i = open + 1; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === quote) return i;
    else if (quote !== '`' && src[i] === '\n') return -1;
  }
  return -1;
}

/** Whitespace collapsed and trimmed, at most `max` characters. */
export function cleanText(s: string, max = 300): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
