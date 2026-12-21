import { describe, expect, it } from 'vitest';
import { docxDocument } from '../../../src/agent-execution/infrastructure/documents/docx-document.js';
import { markdownBlocks } from '../../../src/agent-execution/infrastructure/documents/markdown-blocks.js';
import { pdfDocument } from '../../../src/agent-execution/infrastructure/documents/pdf-document.js';
import { xlsxDocument } from '../../../src/agent-execution/infrastructure/documents/xlsx-document.js';
import { documentText } from '../../../src/product/infrastructure/models/attachment-text.js';

const REPORT = '# Export report\n\nThe statement export stops at row 1001 with error E-4471.';

describe('attachment text', () => {
  it('reads the text of a PDF, page by page', async () => {
    const text = await documentText('pdf', await pdfDocument(markdownBlocks(REPORT), 'Report'));
    expect(text).toContain('--- page 1 ---');
    expect(text).toContain('E-4471');
  });

  it('reads the text of a Word document', async () => {
    const text = await documentText('docx', await docxDocument(markdownBlocks(REPORT), 'Report'));
    expect(text).toContain('Export report');
    expect(text).toContain('E-4471');
  });

  it('reads every sheet of a workbook as rows of cells', async () => {
    const rows = [
      ['Row', 'Error'],
      ['1001', 'E-4471'],
    ];
    const text = await documentText('xlsx', await xlsxDocument(rows, 'Failures'));
    expect(text).toContain('--- sheet Failures ---');
    expect(text).toContain('1001\tE-4471');
  });

  it('refuses a file that is not what its type says', async () => {
    await expect(documentText('pdf', Buffer.from('not a pdf'))).rejects.toThrow();
  });
});
