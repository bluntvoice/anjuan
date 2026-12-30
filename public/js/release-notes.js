// The release body is untrusted. Only this fixed set of elements can be emitted.
export function parseReleaseNoteInline(text) {
  const parts = [];
  let index = 0;
  for (const match of text.matchAll(/\*\*([^*\n]+)\*\*|\x60([^\x60\n]+)\x60/g)) {
    if (index < match.index) parts.push({ type: 'text', text: text.slice(index, match.index) });
    parts.push({ type: match[1] ? 'strong' : 'code', text: match[1] || match[2] });
    index = match.index + match[0].length;
  }
  if (index < text.length) parts.push({ type: 'text', text: text.slice(index) });
  return parts;
}

export function parseReleaseNotes(markdown) {
  const blocks = [];
  let block;
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) { block = null; continue; }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    const list = /^([-*+]|\d+[.)])\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'h' + heading[1].length, text: heading[2] });
      block = null;
    } else if (list) {
      const type = /^\d/.test(list[1]) ? 'ol' : 'ul';
      if (block?.type !== type) {
        block = { type, items: [] };
        blocks.push(block);
      }
      block.items.push(list[2]);
    } else if (block?.type === 'p') {
      block.text += '\n' + line;
    } else {
      block = { type: 'p', text: line };
      blocks.push(block);
    }
  }
  return blocks;
}

export function renderReleaseNotes(markdown, elFn) {
  const inline = text => parseReleaseNoteInline(text).map(part =>
    part.type === 'text' ? part.text : elFn(part.type, {}, part.text));
  return parseReleaseNotes(markdown).map(block => elFn(block.type, {},
    block.items ? block.items.map(item => elFn('li', {}, inline(item))) : inline(block.text)));
}
