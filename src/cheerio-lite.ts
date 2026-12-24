// A stand-in for the part of cheerio the crawler uses (BLIMP-99): load a page, pick elements with a CSS selector, and
// read their text and attributes. It is built on the same parts cheerio is built from, in their fixed versions: parse5
// (the parser cheerio.load uses, with the same options), domhandler, css-select and domutils. cheerio 1.2.0 still asks
// for domutils 3 and css-select 5, whose security warnings have no fix in those lines: a deeply nested or very wide page
// can make reading it very slow or overflow the call stack. The fixed versions do neither.
//
// Only what src/ab-intelligems.ts, src/discover.ts, src/harvest.ts and src/validate.ts call is here, with cheerio's
// behaviour: $(selector) and $(node), .length, .first(), .find(), .each(), .map().get(), .text(), .attr() and .remove(),
// and $.text() for the whole page. When cheerio releases on the fixed parts, those four files can import 'cheerio'
// again by changing their import line, and this file can go.
import { _compileUnsafe, prepareContext } from 'css-select';
import { hasChildren, isTag, type AnyNode, type Document, type Element } from 'domhandler';
import * as DomUtils from 'domutils';
import { parse } from 'parse5';
import { adapter } from 'parse5-htmlparser2-tree-adapter';

/** How css-select moves around the page: domutils, as cheerio passes it. */
const ADAPTER = { ...DomUtils, isTag } as unknown as Parameters<typeof prepareContext<AnyNode, Element>>[1];

/**
 * css-select 7 counts a tag holding only spaces or line breaks as :empty; cheerio did not, nor do browsers today. The
 * A/B reader runs selectors from a store's own CSS, so this keeps that reading.
 */
const PSEUDOS = { empty: (el: Element) => !el.children.some((child) => isTag(child) || DomUtils.getText(child) !== '') };

/** Attributes HTML treats as on or off: cheerio's .attr() gives their name when they are there. */
const BOOLEAN_ATTRIBUTE = /^(?:autofocus|autoplay|async|checked|controls|defer|disabled|hidden|loop|multiple|open|readonly|required|scoped|selected)$/i;

/** Some nodes of one page, in document order, as cheerio's selection holds them. */
export class Selection<T extends AnyNode = Element> {
  constructor(readonly nodes: T[]) {}

  get length(): number {
    return this.nodes.length;
  }

  /** The first node alone (none when there is none). */
  first(): Selection<T> {
    return new Selection(this.nodes.slice(0, 1));
  }

  /**
   * The elements below these nodes that match the selector, in page order, found the way cheerio finds them: css-select
   * reads the selector with these nodes as its context (a starting element can stand for the selector's first part, so
   * from a div "div > p" finds the div's own paragraphs), and domutils walks these nodes' child elements and everything
   * inside them, the inside of <template> included. (css-select's own search would skip template contents, and still
   * walks deep pages the slow way.) A selector css-select cannot read throws, as in cheerio.
   */
  find(selector: string): Selection<Element> {
    const context: AnyNode[] = this.nodes;
    const children = context.flatMap((node) => (hasChildren(node) ? node.children.filter(isTag) : []));
    const query = _compileUnsafe<AnyNode, Element>(selector, { context, pseudos: PSEUDOS }, children);
    const from = prepareContext<AnyNode, Element>(children, ADAPTER, query.shouldTestNextSiblings);
    return new Selection(DomUtils.find((node) => isTag(node) && query(node), from, true, Number.POSITIVE_INFINITY) as Element[]);
  }

  /** Calls `fn` with each node and its place; a `false` from it stops there. */
  each(fn: (index: number, node: T) => unknown): this {
    for (let i = 0; i < this.nodes.length; i++) if (fn(i, this.nodes[i]) === false) break;
    return this;
  }

  /** What `fn` gives for each node: null and undefined are left out, arrays are spread, as cheerio's .map().get(). */
  map<R>(fn: (index: number, node: T) => R | R[] | null | undefined): { get(): R[] } {
    const out: R[] = [];
    this.nodes.forEach((node, i) => {
      const v = fn(i, node);
      if (Array.isArray(v)) out.push(...v);
      else if (v !== null && v !== undefined) out.push(v);
    });
    return { get: () => out };
  }

  /** The text of all these nodes and everything in them, joined (textContent: script and style text included). */
  text(): string {
    return DomUtils.textContent(this.nodes);
  }

  /** An attribute of the first node, as cheerio reads it; undefined when it is not there. */
  attr(name: string): string | undefined {
    const el = this.nodes[0];
    if (!el || !isTag(el)) return undefined;
    if (Object.prototype.hasOwnProperty.call(el.attribs, name)) return BOOLEAN_ATTRIBUTE.test(name) ? name : el.attribs[name];
    if (el.name === 'option' && name === 'value') return DomUtils.textContent(el.children);
    if (el.name === 'input' && (el.attribs.type === 'radio' || el.attribs.type === 'checkbox') && name === 'value') return 'on';
    return undefined;
  }

  /** Takes these nodes out of the page. */
  remove(): this {
    for (const node of this.nodes) DomUtils.removeElement(node);
    return this;
  }
}

/** A loaded page: $(selector) finds elements in it, $(node) wraps one of its nodes, $.text() is all of its text. */
export type CheerioAPI = {
  (selector: string): Selection<Element>;
  <T extends AnyNode>(node: T): Selection<T>;
  text(): string;
};

/** Reads a whole page the way cheerio.load does by default: parse5, with scripting on (a <noscript>'s inside is text). */
export function load(html: string): CheerioAPI {
  const root = parse(html, { treeAdapter: adapter, scriptingEnabled: true }) as unknown as Document;
  const $ = ((input: string | AnyNode) => (typeof input === 'string' ? new Selection<AnyNode>([root]).find(input) : new Selection([input]))) as CheerioAPI;
  $.text = () => DomUtils.textContent(root);
  return $;
}
