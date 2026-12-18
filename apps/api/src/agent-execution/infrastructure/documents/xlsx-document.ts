import ExcelJS from 'exceljs';

const WIDTH_MIN = 8;
const WIDTH_MAX = 60;

export async function xlsxDocument(rows: readonly string[][], title: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Rogo';
  workbook.title = title;
  const sheet = workbook.addWorksheet(sheetName(title), {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  for (const row of rows) sheet.addRow(row.map((cell) => cellValue(cell)));
  sheet.getRow(1).font = { bold: true };
  const columns = Math.max(0, ...rows.map((row) => row.length));
  for (let index = 1; index <= columns; index += 1) {
    const longest = Math.max(0, ...rows.map((row) => (row[index - 1] ?? '').length));
    sheet.getColumn(index).width = Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, longest + 2));
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function sheetName(title: string): string {
  const clean = title
    .replaceAll(/[[\]:*?/\\]/g, ' ')
    .trim()
    .slice(0, 31);
  return clean === '' ? 'Sheet1' : clean;
}

const DIGITS = /^\d{1,15}$/;

function cellValue(text: string): string | number {
  const parts = (text.startsWith('-') ? text.slice(1) : text).split('.');
  const numeric =
    parts.length <= 2 && parts.every((part) => DIGITS.test(part)) && !/^-?0\d/.test(text);
  return numeric ? Number(text) : text;
}
