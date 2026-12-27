import { headings, sectionRange, splitLines } from '@rogo/api-schemas/primitives';

export const TRIAGE_CODE_READ = 'Code read during triage';
export const TRIAGE_LIKELY_CODE =
  'Likely code (a hypothesis from the code map, not a reading of the code)';
export const TRIAGE_POSSIBLE_CAUSE = 'Possible cause';

const FROM_CODE: ReadonlySet<string> = new Set([
  TRIAGE_CODE_READ,
  TRIAGE_LIKELY_CODE,
  TRIAGE_POSSIBLE_CAUSE,
]);

export function withoutTriageCode(text: string): string {
  const cut = headings(text, { levels: [2] })
    .filter((heading) => FROM_CODE.has(heading.text))
    .flatMap((heading) => sectionRange(text, heading) ?? []);
  if (cut.length === 0) return text;
  return splitLines(text)
    .filter((_, index) => !cut.some(({ start, end }) => index + 1 >= start && index + 1 <= end))
    .join('\n')
    .trimEnd();
}
