import fs from 'node:fs';
import path from 'node:path';

export function parseVersionChangelog(markdown, version) {
  const empty = { version, date: '', notes: '' };
  if (typeof markdown !== 'string' || !version) return empty;
  const lines = markdown.split(/\r\n?|\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = /^##\s+v([^\s（(]+)(?:\s*[（(]([^）)]+)[）)])?\s*$/.exec(lines[i]);
    if (match?.[1] !== version) continue;
    let end = i + 1;
    while (end < lines.length && !/^##\s+/.test(lines[end])) end++;
    return { version, date: match[2]?.trim() || '', notes: lines.slice(i + 1, end).join('\n').trim() };
  }
  return empty;
}

export function readCurrentChangelog({ root, version }) {
  try {
    return parseVersionChangelog(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version);
  } catch {
    return { version, date: '', notes: '' };
  }
}
