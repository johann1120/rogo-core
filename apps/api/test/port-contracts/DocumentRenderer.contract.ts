import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { DocumentRenderer } from '../../src/agent-execution/core/ports/DocumentRenderer.port.js';

export function zipEntries(zip: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  const end = zip.lastIndexOf(Buffer.from('504b0506', 'hex'));
  if (end === -1) return entries;
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let entry = 0; entry < count; entry += 1) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    entries.set(name, (method === 8 ? inflateRawSync(data) : data).toString('utf8'));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

const MARKDOWN = [
  '# Quarterly plan',
  '',
  'Ship the **rate** fix and *review* it. See [the notes](https://example.com/notes).',
  '',
  '- First step',
  '  - Nested step',
  '1. Numbered',
  '',
  '| Product | Rate |',
  '| --- | --- |',
  '| Saver | 4.10 |',
  '',
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(2)>',
  '[bad](javascript:alert(3))',
].join('\n');

const CSV = 'Product,Rate,Note\r\nSaver,4.10,"Fees, none"\r\nKids,3.5,=SUM(A1)\r\n';

export function describeDocumentRendererContract(name: string, make: () => DocumentRenderer): void {
  describe(`DocumentRenderer contract: ${name}`, () => {
    it('makes a standalone HTML page with the headings and cells and no script', async () => {
      const html = (await make().render('html', MARKDOWN, 'Quarterly plan')).toString('utf8');
      expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(html).toMatch(/<h1>Quarterly plan<\/h1>/);
      expect(html).toMatch(/<td>Saver<\/td>/);
      expect(html).not.toMatch(/<script/i);
      const tags = html.split('<').map((part) => part.split('>')[0] ?? '');
      expect(tags.filter((tag) => /\son[a-z]+=/i.test(tag))).toEqual([]);
      expect(html).not.toMatch(/href="javascript:/i);
    });

    it('makes a Word document whose body holds the headings and cells', async () => {
      const docx = await make().render('docx', MARKDOWN, 'Quarterly plan');
      expect(docx.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
      const body = zipEntries(docx).get('word/document.xml') ?? '';
      expect(body).toContain('Quarterly plan');
      expect(body).toContain('Saver');
      expect(body).toContain('4.10');
      expect(body).not.toContain('<script');
    });

    it('makes a PDF with its font', async () => {
      const pdf = await make().render('pdf', MARKDOWN, 'Quarterly plan');
      expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(pdf.includes('Roboto')).toBe(true);
      expect(pdf.subarray(-8).toString('latin1')).toContain('%%EOF');
    });

    it('makes a workbook from the CSV rows', async () => {
      const xlsx = await make().render('xlsx', CSV, 'Rates');
      expect(xlsx.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
      const entries = zipEntries(xlsx);
      expect(entries.has('xl/workbook.xml')).toBe(true);
      const text = [...entries.entries()]
        .filter(([path]) => path.startsWith('xl/'))
        .map(([, body]) => body)
        .join('');
      for (const cell of ['Product', 'Saver', 'Fees, none', 'Kids']) expect(text).toContain(cell);
      expect(text).toContain('Rates');
    });
  });
}
