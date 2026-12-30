import assert from 'node:assert/strict';
import { parseReleaseNoteInline, parseReleaseNotes, renderReleaseNotes } from '../../public/js/release-notes.js';
import { el } from '../../public/js/api.js';
import { Element } from './renderer-dom.js';

globalThis.document = {
  createElement: tag => new Element(tag),
  createTextNode: value => new Element('#text', value),
};
assert.deepEqual(parseReleaseNoteInline('左**粗体** · `x`右'), [
  { type: 'text', text: '左' }, { type: 'strong', text: '粗体' },
  { type: 'text', text: ' · ' }, { type: 'code', text: 'x' }, { type: 'text', text: '右' },
]);
assert.deepEqual(parseReleaseNoteInline('**未闭合 `'), [{ type: 'text', text: '**未闭合 `' }]);
const body = '# 一\r\n## 二\r### 三\n#### 四\n段落\r\n换行\n\n另段\n- **a**\n* b\n+ c\n1. d\n2) `e`';
const blocks = parseReleaseNotes(body);
assert.deepEqual(blocks.map(b => b.type), ['h1', 'h2', 'h3', 'h4', 'p', 'p', 'ul', 'ol']);
assert.equal(blocks[4].text, '段落\n换行');
assert.deepEqual(blocks[6].items, ['**a**', 'b', 'c']);
assert.deepEqual(blocks[7].items, ['d', '`e`']);
assert.deepEqual(parseReleaseNotes(' \r\n '), []);
const hostile = '<img src=x onerror=alert(1)><script>bad()</script>[X](javascript:alert(1)) https://example.org';
const root = el('div', {}, renderReleaseNotes(body + '\n\n' + hostile + '\n- **<svg onload=x>**\n- `</code><a>`', el));
assert.equal(root.querySelector('ul li strong').textContent, 'a');
assert.equal(root.querySelector('ol li code').textContent, 'e');
assert(root.textContent.includes(hostile));
assert(root.textContent.includes('<svg onload=x>'));
assert(root.textContent.includes('</code><a>'));
assert.equal(root.querySelector('img, script, a, svg, [onload], [onerror]'), null);
console.log('Release notes block, inline and text-only rendering passed');
