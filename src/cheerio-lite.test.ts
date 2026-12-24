// npm test: the stand-in for cheerio (cheerio-lite.ts) reads pages the way cheerio did for the crawler: what $(selector)
// finds and where from, text, attributes, removing parts of a page, and the very deep pages cheerio 1.2.0 could not read
// (BLIMP-99: a page nested 10,000 tags deep overflowed the call stack; 100,000 took seconds to search).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { load } from './cheerio-lite.js';
import { textSwap } from './ab-intelligems.js';
import { buildOf } from './discover.js';

const PAGE = `<!doctype html><html lang="en"><head>
<title>Linen &amp; Co | Shop</title>
<meta name="description" content="  Soft  linen ">
<meta property="og:site_name" content="Linen Co">
<style>.hero { color: red }</style>
</head><body>
<header><nav><a href="https://linen.example/">Home</a></nav></header>
<main><div id="a"><p>one</p><div><p>two</p></div></div>
<template><a href="https://linen.example/hidden">In a template</a></template>
<noscript><a href="https://linen.example/nojs">No script</a></noscript>
<form><input type="checkbox" name="c" checked><select><option>First</option><option value="b">Second</option></select></form>
</main>
<footer><a href="/about">About</a></footer>
<script>var shop = 1;</script>
</body></html>`;

test('$(selector) finds elements across the page, in page order, with their text and attributes', () => {
  const $ = load(PAGE);
  assert.equal($('title').first().text(), 'Linen & Co | Shop');
  assert.equal($('meta[name="description"]').attr('content'), '  Soft  linen ');
  assert.equal($('meta[name="keywords"]').attr('content'), undefined);
  assert.equal($('meta[name="keywords"]').length, 0);
  assert.deepEqual($('header a, nav a, footer a').map((_i, a) => $(a).attr('href')).get(), ['https://linen.example/', '/about']);
  assert.deepEqual($('p').map((_i, p) => $(p).text()).get(), ['one', 'two']);
});

test('find() searches inside where it starts, the starting element counting for the selector, as cheerio does', () => {
  const $ = load(PAGE);
  assert.deepEqual($('#a').find('p').map((_i, p) => $(p).text()).get(), ['one', 'two']);
  assert.deepEqual($('#a').find('div > p').map((_i, p) => $(p).text()).get(), ['one', 'two'], '#a is a div too');
  assert.deepEqual($('#a').find('div div > p').map((_i, p) => $(p).text()).get(), ['two']);
  assert.equal(load('<div><section id="s"><p>x</p></section></div>')('#s').find('div > p').length, 0, 'a div outside does not count');
  assert.equal($('#nothing').find('p').length, 0);
  assert.equal($('main').find('main').length, 0, 'not the element itself');
});

test('the inside of a <template> is searched and read, and a <noscript> holds text, as cheerio does', () => {
  const $ = load(PAGE);
  assert.deepEqual($('a[href^="http"]').map((_i, a) => $(a).attr('href')).get(), ['https://linen.example/', 'https://linen.example/hidden']);
  assert.match($('noscript').text(), /<a href="https:\/\/linen\.example\/nojs">No script<\/a>/);
  assert.match($('body').text(), /In a template/);
  assert.match($.text(), /var shop = 1;/, 'script and style text count, as in cheerio');
});

test('attr() as cheerio reads it: on-off attributes by name, an option\'s text, a checkbox\'s "on"', () => {
  const $ = load(PAGE);
  assert.equal($('input').attr('checked'), 'checked');
  assert.equal($('input').attr('value'), 'on');
  assert.deepEqual($('option').map((_i, o) => $(o).attr('value')).get(), ['First', 'b']);
});

test('each() stops on false; map().get() leaves out null and spreads arrays', () => {
  const $ = load('<ul><li>a</li><li>b</li><li>c</li></ul>');
  const seen: string[] = [];
  $('li').each((_i, li) => { seen.push($(li).text()); return seen.length < 2; });
  assert.deepEqual(seen, ['a', 'b']);
  assert.deepEqual($('li').map((i, li) => (i === 1 ? null : [$(li).text(), i])).get(), ['a', 0, 'c', 2]);
});

test('remove() takes elements out of the page', () => {
  const $ = load(PAGE);
  $('script, style, noscript, template, header, footer, nav').remove();
  assert.equal($('a').length, 0);
  assert.equal($('body').text().replace(/\s+/g, ' ').trim(), 'onetwo FirstSecond');
});

test('a selector css-select cannot read throws, and :empty keeps the browsers\' reading', () => {
  const $ = load('<div class="x"></div><div class="y"> </div>');
  assert.throws(() => $('.nope['));
  assert.deepEqual($('div:empty').map((_i, d) => $(d).attr('class')).get(), ['x'], 'a space is not empty');
});

const deep = (depth: number, inner = 'x') => `<body>${'<b>'.repeat(depth)}${inner}${'</b>'.repeat(depth)}</body>`;

test('a page 10,000 tags deep is read, where cheerio 1.2.0 overflowed the call stack', () => {
  const $ = load(deep(10_000));
  assert.equal($('body').text(), 'x');
  assert.equal($.text(), 'x');
  const swap = textSwap(load(`<html><head><style>html.ig-a .old { display: none } html.ig-a .new { display: inline }</style></head>${deep(10_000, '<i class="old">Old words</i><i class="new">New words</i>')}</html>`), 'ig-a', 'html');
  assert.deepEqual(swap, { from: ['Old words'], to: ['New words'] });
});

test('a page 100,000 tags deep is searched in a moment, where cheerio 1.2.0 took seconds', () => {
  const $ = load(deep(100_000));
  const start = performance.now();
  assert.equal($('b').length, 100_000);
  assert.ok(performance.now() - start < 1000, `took ${Math.round(performance.now() - start)} ms`);
});

test('buildOf still reads a store page, and gives up quietly on a page that is only nesting', () => {
  const styles = Array.from({ length: 45 }, (_, i) => `<div class="s-${i}">${'words '.repeat(10)}</div>`).join('');
  assert.equal(buildOf(`<html><body><header class="h"></header><main>${styles}</main></body></html>`)?.length, 45);
  assert.equal(buildOf(deep(12_000)), null);
});
