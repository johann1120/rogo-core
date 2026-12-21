import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { extractText } from 'unpdf';

export const DOCUMENT_TYPES = new Set(['pdf', 'docx', 'xlsx']);

const SHEET_ROWS = 2000;

export async function documentText(extension: string, content: Buffer): Promise<string> {
  if (extension === 'pdf') return await pdfText(content);
  if (extension === 'docx') {
    const { value } = await mammoth.extractRawText({ buffer: content });
    return value.trim();
  }
  if (extension === 'xlsx') return await workbookText(content);
  throw new Error(`No reader for .${extension}`);
}

async function pdfText(content: Buffer): Promise<string> {
  const { text } = await extractText(new Uint8Array(content), { mergePages: false });
  const pages = text.map((page) => page.trim());
  if (pages.every((page) => page === '')) return '';
  return pages
    .map((page, index) => `--- page ${String(index + 1)} ---\n${page === '' ? '(no text)' : page}`)
    .join('\n\n');
}

async function workbookText(content: Buffer): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(content).buffer);
  const sheets: string[] = [];
  workbook.eachSheet((sheet) => {
    const rows: string[] = [];
    sheet.eachRow((row, number) => {
      if (number > SHEET_ROWS) return;
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell) => {
        cells.push(cell.text.replaceAll(/\s+/g, ' ').trim());
      });
      rows.push(cells.join('\t'));
    });
    const cut =
      sheet.rowCount > SHEET_ROWS ? [`(${String(sheet.rowCount - SHEET_ROWS)} more rows)`] : [];
    sheets.push([`--- sheet ${sheet.name} ---`, ...rows, ...cut].join('\n'));
  });
  return sheets.join('\n\n').trim();
}
