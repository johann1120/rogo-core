import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pdfmake, { type Content, type DocumentDefinition } from 'pdfmake';
import type { Block, Inline, ListItem } from './markdown-blocks.js';

const require = createRequire(import.meta.url);
const FONT_DIR = path.join(
  path.dirname(require.resolve('pdfmake/package.json')),
  'build',
  'fonts',
  'Roboto',
);

export const PDF_FONT = {
  normal: path.join(FONT_DIR, 'Roboto-Regular.ttf'),
  bold: path.join(FONT_DIR, 'Roboto-Medium.ttf'),
  italics: path.join(FONT_DIR, 'Roboto-Italic.ttf'),
  bolditalics: path.join(FONT_DIR, 'Roboto-MediumItalic.ttf'),
};

const MONO_FONT = path.join(
  'src',
  'agent-execution',
  'infrastructure',
  'documents',
  'fonts',
  'RobotoMono-Regular.ttf',
);

function exists(file: string): boolean {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path derived from this module's own location.
  return existsSync(file);
}

export function findMonoFont(from: string): string {
  const start = from.startsWith('file:') ? fileURLToPath(from) : from;
  let dir = path.dirname(start);
  for (;;) {
    const candidate = path.join(dir, MONO_FONT);
    if (exists(path.join(dir, 'package.json')) && exists(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`no ${MONO_FONT} above ${start}`);
    dir = parent;
  }
}

let mono: string | undefined;

function monoFont(): string {
  mono ??= findMonoFont(import.meta.url);
  return mono;
}

export const PDF_MONO_FONT = 'RobotoMono';

let configured = false;

function configure(): void {
  if (configured) return;
  const file = monoFont();
  const files: ReadonlySet<string> = new Set([...Object.values(PDF_FONT), file]);
  pdfmake.setFonts({
    Roboto: PDF_FONT,
    [PDF_MONO_FONT]: { normal: file, bold: file, italics: file, bolditalics: file },
  });
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy((path) => files.has(path));
  configured = true;
}

const HEADING_SIZES = [20, 16, 14, 12.5, 11.5, 11];

function text(inlines: readonly Inline[]): Record<string, unknown> {
  return {
    text: inlines.map((inline) => ({
      text: inline.text,
      bold: inline.bold ?? false,
      italics: inline.italic ?? false,
      ...(inline.code === true && { background: '#f5f5f1', font: PDF_MONO_FONT }),
      ...(inline.link !== undefined && {
        link: inline.link,
        color: '#00594a',
        decoration: 'underline' as const,
      }),
    })),
  };
}

function listOf(
  items: readonly ListItem[],
  ordered: boolean,
  start: number,
  depth: number,
): { list: { ol: Content[] } | { ul: Content[] }; next: number } {
  const out: Content[] = [];
  let at = start;
  while (at < items.length) {
    const item = items.at(at);
    if (item === undefined || item.depth < depth) break;
    if (item.depth > depth) {
      const nested = listOf(items, ordered, at, item.depth);
      const last = out.pop();
      out.push({ stack: [...(last === undefined ? [] : [last]), nested.list as Content] });
      at = nested.next;
      continue;
    }
    out.push({ ...text(item.inlines), margin: [0, 0, 0, 2] });
    at += 1;
  }
  return { list: ordered ? { ol: out } : { ul: out }, next: at };
}

function content(block: Block): Content {
  switch (block.kind) {
    case 'heading': {
      return {
        ...text(block.inlines),
        bold: true,
        fontSize: HEADING_SIZES[Math.min(5, Math.max(0, block.level - 1))] ?? 11,
        margin: [0, 12, 0, 4],
      };
    }
    case 'paragraph': {
      return { ...text(block.inlines), margin: [0, 0, 0, 8] };
    }
    case 'quote': {
      return { ...text(block.inlines), margin: [16, 0, 0, 8], color: '#636860' };
    }
    case 'list': {
      return { ...listOf(block.items, block.ordered, 0, 0).list, margin: [0, 0, 0, 8] };
    }
    case 'table': {
      return {
        table: {
          headerRows: 1,
          body: [
            block.header.map((cell) => ({ ...text(cell), bold: true, fillColor: '#f5f5f1' })),
            ...block.rows.map((row) => row.map((cell) => text(cell))),
          ] as Content[],
        },
        layout: { hLineColor: () => '#d3d8cf', vLineColor: () => '#d3d8cf' },
        margin: [0, 4, 0, 10],
      };
    }
    case 'code': {
      return {
        table: {
          widths: ['*'],
          body: [
            [{ text: block.text, fontSize: 9, font: PDF_MONO_FONT, preserveLeadingSpaces: true }],
          ],
        },
        layout: 'noBorders',
        fillColor: '#f5f5f1',
        margin: [0, 0, 0, 8],
      };
    }
    case 'rule': {
      return {
        canvas: [
          { type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.5, lineColor: '#d3d8cf' },
        ],
        margin: [0, 6, 0, 10],
      };
    }
  }
}

export async function pdfDocument(blocks: readonly Block[], title: string): Promise<Buffer> {
  configure();
  const definition: DocumentDefinition = {
    info: { title, creator: 'Rogo', producer: 'Rogo' },
    pageSize: 'A4',
    pageMargins: [48, 56, 48, 56],
    defaultStyle: { font: 'Roboto', fontSize: 10.5, lineHeight: 1.3, color: '#1e2420' },
    content: blocks.map((block) => content(block)),
  };
  return pdfmake.createPdf(definition).getBuffer();
}
