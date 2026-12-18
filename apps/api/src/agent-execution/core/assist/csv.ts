const CSV_FIELD = /"(?:[^"]|"")*"|[^",\r\n]*/y;

function csvFailure(text: string, at: number, quoted: boolean): string {
  const next = text.charAt(at);
  const where = `at character ${String(at + 1)}`;
  if (quoted) return `a quoted field ends before "${next}" ${where}`;
  if (next === '"') return `a quote inside an unquoted field ${where}`;
  return `a carriage return without a line feed ${where}`;
}

function lineBreakAt(text: string, at: number): number {
  if (text.charAt(at) === '\n') return 1;
  return text.charAt(at) === '\r' && text.charAt(at + 1) === '\n' ? 2 : 0;
}

export function csvProblem(text: string): string | null {
  if (text.trim() === '') return 'the file is empty';
  let at = 0;
  let row = 1;
  let cells = 0;
  let width: number | null = null;
  while (at < text.length) {
    cells += 1;
    const quoted = text.charAt(at) === '"';
    CSV_FIELD.lastIndex = at;
    const field = CSV_FIELD.exec(text)?.[0] ?? '';
    if (quoted && !field.startsWith('"')) return 'a quoted field is never closed';
    at += field.length;
    if (text.charAt(at) === ',') {
      at += 1;
      continue;
    }
    const step = lineBreakAt(text, at);
    if (step === 0 && at < text.length) return csvFailure(text, at, quoted);
    width ??= cells;
    if (cells !== width)
      return `row ${String(row)} has ${String(cells)} columns; the first row has ${String(width)}`;
    row += 1;
    cells = 0;
    at += step;
  }
  return null;
}

export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  while (at < text.length) {
    CSV_FIELD.lastIndex = at;
    const field = CSV_FIELD.exec(text)?.[0] ?? '';
    row.push(field.startsWith('"') ? field.slice(1, -1).replaceAll('""', '"') : field);
    at += field.length;
    if (text.charAt(at) === ',') {
      at += 1;
      if (at === text.length) row.push('');
      continue;
    }
    rows.push(row);
    row = [];
    at += Math.max(1, lineBreakAt(text, at));
  }
  return rows;
}
