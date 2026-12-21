const characters = new Intl.Segmenter('en', { granularity: 'grapheme' });
export function summaryLength(value: string) {
  return [...characters.segment(value)].length;
}

export function summaryChange(original: string, suggested: string | undefined, limit: number) {
  if (original.trim() && summaryLength(original) <= limit) return null;
  const name = suggested?.trim();
  if (!name || summaryLength(name) > limit)
    return { refused: `Supply a ticketSummary within ${String(limit)} characters.` };
  return { original, name };
}

export function summaryDetail(original: string, detail: string) {
  return [original, detail].filter((text) => text.length > 0).join('\n\n');
}
