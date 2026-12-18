import { crc32 } from 'node:zlib';
import { csvRows } from '../../assist/csv.js';
import {
  type DocumentRenderer,
  DocumentRenderFailed,
  type RenderedFormat,
} from '../DocumentRenderer.port.js';

function escaped(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function stored(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text, 'utf8');
    const path = Buffer.from(name, 'utf8');
    const sum = crc32(data);
    const local = Buffer.alloc(30);
    Buffer.from('504b0304', 'hex').copy(local, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    Buffer.from('504b0102', 'hex').copy(central, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, path, data);
    centrals.push(central, path);
    offset += local.length + path.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  Buffer.from('504b0506', 'hex').copy(end, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function wrapped(tag: string, text: string): string {
  return `<${tag}>${escaped(text)}</${tag}>`;
}

function lines(source: string) {
  const headings: string[] = [];
  const cells: string[] = [];
  const text: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    const heading = trimmed.replace(/^#{1,6}/, '');
    if (trimmed.startsWith('#') && heading.startsWith(' ')) headings.push(heading.trim());
    else if (trimmed.startsWith('|') && !/^[\s:|-]+$/.test(trimmed))
      cells.push(
        ...line
          .split('|')
          .map((cell) => cell.trim())
          .filter((cell) => cell !== ''),
      );
    else if (line.trim() !== '') text.push(line.trim());
  }
  return { headings, cells, text };
}

export class FakeDocumentRenderer implements DocumentRenderer {
  readonly calls: { format: RenderedFormat; source: string; name: string }[] = [];
  private failing: string | null = null;

  failNext(message: string): void {
    this.failing = message;
  }

  render(format: RenderedFormat, source: string, name: string): Promise<Buffer> {
    this.calls.push({ format, source, name });
    if (this.failing !== null) {
      const message = this.failing;
      this.failing = null;
      return Promise.reject(new DocumentRenderFailed(message));
    }
    return Promise.resolve(this.rendered(format, source, name));
  }

  private rendered(format: RenderedFormat, source: string, name: string): Buffer {
    const { headings, cells, text } = lines(source);
    switch (format) {
      case 'html': {
        return Buffer.from(
          [
            '<!DOCTYPE html>',
            `<html><head><title>${escaped(name)}</title></head><body>`,
            ...headings.map((heading) => wrapped('h1', heading)),
            ...text.map((line) => wrapped('p', line)),
            cells.length > 0
              ? `<table><tr>${cells.map((cell) => wrapped('td', cell)).join('')}</tr></table>`
              : '',
            '</body></html>',
          ].join('\n'),
          'utf8',
        );
      }
      case 'pdf': {
        return Buffer.from(
          `%PDF-1.7\n/BaseFont /AAAAAA+Roboto-Regular\n(${[...headings, ...text].join(' ')})\n%%EOF\n`,
          'latin1',
        );
      }
      case 'docx': {
        return stored({
          '[Content_Types].xml': '<Types/>',
          'word/document.xml': `<w:document>${[...headings, ...text, ...cells].map((part) => wrapped('w:t', part)).join('')}</w:document>`,
        });
      }
      case 'xlsx': {
        return stored({
          '[Content_Types].xml': '<Types/>',
          'xl/workbook.xml': `<workbook><sheets><sheet name="${escaped(name)}"/></sheets></workbook>`,
          'xl/worksheets/sheet1.xml': `<worksheet>${csvRows(source)
            .flat()
            .map((cell) => `<c><is><t>${escaped(cell)}</t></is></c>`)
            .join('')}</worksheet>`,
        });
      }
    }
  }
}
