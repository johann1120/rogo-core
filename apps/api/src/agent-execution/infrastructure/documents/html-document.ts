import sanitizeHtml from 'sanitize-html';
import type { Block, Inline, ListItem } from './markdown-blocks.js';

const STYLE = [
  'body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1e2420;line-height:1.55;max-width:46rem;margin:2.5rem auto;padding:0 1.25rem}',
  'h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.6em 0 .5em}',
  'table{border-collapse:collapse;margin:1em 0}',
  'th,td{border:1px solid #d3d8cf;padding:.35em .6em;text-align:left;vertical-align:top}',
  'th{background:#f5f5f1}',
  'code,pre{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}',
  'pre{background:#f5f5f1;padding:.8em 1em;overflow-x:auto;border-radius:6px}',
  'blockquote{margin:1em 0;padding-left:1em;border-left:3px solid #d3d8cf;color:#636860}',
  'a{color:#00594a}',
].join('');

function escaped(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function inlineHtml(inline: Inline): string {
  if (inline.lineBreak) return '<br>';
  let html = escaped(inline.text);
  if (inline.code) html = `<code>${html}</code>`;
  if (inline.bold) html = `<strong>${html}</strong>`;
  if (inline.italic) html = `<em>${html}</em>`;
  if (inline.link !== undefined) html = `<a href="${escaped(inline.link)}">${html}</a>`;
  return html;
}

function inlinesHtml(inlines: readonly Inline[]): string {
  return inlines.map((inline) => inlineHtml(inline)).join('');
}

function listHtml(
  tag: 'ol' | 'ul',
  items: readonly ListItem[],
  depth: number,
  start: number,
): { html: string; next: number } {
  let html = `<${tag}>`;
  let at = start;
  while (at < items.length) {
    const item = items.at(at);
    if (item === undefined || item.depth < depth) break;
    if (item.depth > depth) {
      const inner = listHtml(tag, items, item.depth, at);
      html = `${html.replace(/<\/li>$/, '')}${inner.html}</li>`;
      at = inner.next;
      continue;
    }
    html += `<li>${inlinesHtml(item.inlines)}</li>`;
    at += 1;
  }
  return { html: `${html}</${tag}>`, next: at };
}

function cellHtml(cell: readonly Inline[]): string {
  return `<td>${inlinesHtml(cell)}</td>`;
}

function blockHtml(block: Block): string {
  switch (block.kind) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, block.level));
      return `<h${String(level)}>${inlinesHtml(block.inlines)}</h${String(level)}>`;
    }
    case 'paragraph': {
      return `<p>${inlinesHtml(block.inlines)}</p>`;
    }
    case 'quote': {
      return `<blockquote><p>${inlinesHtml(block.inlines)}</p></blockquote>`;
    }
    case 'list': {
      return listHtml(block.ordered ? 'ol' : 'ul', block.items, 0, 0).html;
    }
    case 'table': {
      const head = block.header.map((cell) => `<th>${inlinesHtml(cell)}</th>`).join('');
      const rows = block.rows
        .map((row) => `<tr>${row.map((cell) => cellHtml(cell)).join('')}</tr>`)
        .join('');
      return `<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
    }
    case 'code': {
      return `<pre><code>${escaped(block.text)}</code></pre>`;
    }
    case 'rule': {
      return '<hr>';
    }
  }
}

const ALLOWED = {
  allowedTags: [
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'p',
    'br',
    'hr',
    'strong',
    'em',
    'code',
    'pre',
    'a',
    'ul',
    'ol',
    'li',
    'blockquote',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
  ],
  allowedAttributes: { a: ['href'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  disallowedTagsMode: 'escape' as const,
};

export function htmlDocument(blocks: readonly Block[], title: string): string {
  const body = sanitizeHtml(blocks.map((block) => blockHtml(block)).join('\n'), ALLOWED);
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escaped(title)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    body,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
