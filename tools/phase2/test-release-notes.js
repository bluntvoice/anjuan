import assert from 'node:assert/strict';
import path from 'node:path';
import pkg from '../../package.json' with { type: 'json' };
import { parseVersionChangelog, readCurrentChangelog } from '../../src/lib/app-changelog.js';
import { parseReleaseNoteInline, parseReleaseNotes, renderReleaseNotes } from '../../public/js/release-notes.js';
import { el } from '../../public/js/api.js';
import { Element } from './renderer-dom.js';

const markdown = ['# 更新', '## v1.2.30', '不要串入', '## v1.2.3（2026-12-30）', '',
  '### 修复', '- **正文**', '', '## v1.2.2 (2026-12-29)', '次版', '## v1.2.1', '(正文)',
  '## 说明', '其他内容'].join('\r\n');
assert.deepEqual(parseVersionChangelog(markdown, '1.2.3'),
  { version: '1.2.3', date: '2026-12-30', notes: '### 修复\n- **正文**' });
assert.deepEqual(parseVersionChangelog(markdown, '1.2.2'),
  { version: '1.2.2', date: '2026-12-29', notes: '次版' });
assert.deepEqual(parseVersionChangelog(markdown, '1.2.1'), { version: '1.2.1', date: '', notes: '(正文)' });
const missing = { version: '2.0.0', date: '', notes: '' };
assert.deepEqual(parseVersionChangelog('## v2x0x0\n无效\n## v2.0.0-beta.1\n预览', missing.version), missing);
assert.deepEqual(readCurrentChangelog({ root: import.meta.dirname, version: missing.version }), missing);
const local = readCurrentChangelog({ root: path.resolve(import.meta.dirname, '../..'), version: pkg.version });
assert.equal(local.version, pkg.version);
assert(local.notes && !/^##\s/m.test(local.notes));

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
