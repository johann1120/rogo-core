import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { markdownBlocks } from '../../../src/agent-execution/infrastructure/documents/markdown-blocks.js';
import {
  findMonoFont,
  pdfDocument,
} from '../../../src/agent-execution/infrastructure/documents/pdf-document.js';

const API_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FONT = path.join(
  API_ROOT,
  'src/agent-execution/infrastructure/documents/fonts/RobotoMono-Regular.ttf',
);

describe('the PDF document', () => {
  it('finds the mono font from the built module as from the source', () => {
    for (const from of [
      path.join(API_ROOT, 'dist/agent-execution/infrastructure/documents/pdf-document.js'),
      path.join(API_ROOT, 'src/agent-execution/infrastructure/documents/pdf-document.ts'),
    ])
      expect(findMonoFont(from)).toBe(FONT);
  });

  it('says where it looked when there is no font', () => {
    expect(() => findMonoFont('/nowhere/at/all.js')).toThrow(/RobotoMono-Regular\.ttf above/);
  });

  it('sets code blocks and inline code in the mono font', async () => {
    const plain = await pdfDocument(markdownBlocks('# Notes\n\nJust words.'), 'Notes');
    expect(plain.toString('latin1')).not.toContain('RobotoMono');
    const pdf = await pdfDocument(
      markdownBlocks('# Notes\n\n```\nconst a = 1;\n```\n\n**bold `code`** and *italic `code`*'),
      'Notes',
    );
    expect(pdf.toString('latin1')).toMatch(/\/BaseFont \/[A-Z]{6}\+RobotoMono/);
  });
});
