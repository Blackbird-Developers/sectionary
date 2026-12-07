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
