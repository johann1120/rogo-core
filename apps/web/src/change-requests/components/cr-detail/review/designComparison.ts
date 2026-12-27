import { isRecord } from '@rogo/api-schemas/primitives';

type Json = Record<string, unknown>;

export type PartChangeKind = 'added' | 'removed' | 'changed';

export interface PartChange {
  readonly key: string;
  readonly label: string;
  readonly change: PartChangeKind;
  readonly before: string;
  readonly after: string;
}

export interface DesignComparison {
  readonly sections: readonly PartChange[];
  readonly files: readonly PartChange[];
  readonly verification: readonly PartChange[];
  readonly total: number;
}

const LISTED = new Set(['files', 'verification']);

const SECTION_LABELS = new Map<string, string>([
  ['summary', 'Summary'],
  ['narrative', 'How it works'],
  ['otherArtifacts', 'Other artifacts'],
  ['openQuestions', 'Open questions'],
  ['functionalAreas', 'Functional areas'],
  ['analyses', 'Analyses'],
  ['interfaceChanges', 'Interface changes'],
  ['dataModelChanges', 'Data model changes'],
  ['documentConformance', 'Answers to the documents'],
]);

function sectionLabel(key: string): string {
  const known = SECTION_LABELS.get(key);
  if (known !== undefined) return known;
  const words = key.replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function textOf(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value.join('\n');
  return JSON.stringify(value, null, 2);
}

function rows(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter((v): v is Json => isRecord(v)) : [];
}

function line(label: string, value: unknown): string | null {
  const text = textOf(value);
  if (text === '') return null;
  const body = text.includes('\n') ? `\n${text}` : text;
  return `${label}: ${body}`;
}

function fileText(file: Json): string {
  return [
    line('status', file['status']),
    line('areas', file['areas']),
    line('components', file['components']),
    line('change', file['change']),
    line('satisfies', file['satisfies']),
  ]
    .filter((l) => l !== null)
    .join('\n');
}

function verificationText(entry: Json): string {
  return [
    line('method', entry['method']),
    line('strategy', entry['strategy']),
    line('specs', entry['specs']),
    line('cases', entry['cases']),
  ]
    .filter((l) => l !== null)
    .join('\n');
}

function keyed(
  list: readonly Json[],
  idOf: (row: Json) => string,
  text: (row: Json) => string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of list) {
    const id = idOf(row);
    let key = id;
    let n = 2;
    while (out.has(key)) {
      key = `${id} (${String(n)})`;
      n += 1;
    }
    out.set(key, text(row));
  }
  return out;
}

function changesOf(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  labelOf: (key: string) => string,
): PartChange[] {
  const keys = [...new Set([...before.keys(), ...after.keys()])];
  return keys.flatMap((key): PartChange[] => {
    const was = before.get(key);
    const now = after.get(key);
    if (was === now) return [];
    let change: PartChangeKind = 'changed';
    if (was === undefined) change = 'added';
    else if (now === undefined) change = 'removed';
    return [{ key, label: labelOf(key), change, before: was ?? '', after: now ?? '' }];
  });
}

function sectionsOf(payload: Json): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(payload)) {
    if (LISTED.has(key)) continue;
    const text = textOf(value);
    if (text !== '' && text !== '[]' && text !== '{}') out.set(key, text);
  }
  return out;
}

const text = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value !== '' ? value : fallback;

export function compareDesigns(before: Json | null, after: Json | null): DesignComparison | null {
  if (before === null || after === null) return null;
  const sections = changesOf(sectionsOf(before), sectionsOf(after), sectionLabel);
  const files = changesOf(
    keyed(rows(before['files']), (f) => text(f['path'], '(no path)'), fileText),
    keyed(rows(after['files']), (f) => text(f['path'], '(no path)'), fileText),
    (key) => key,
  );
  const verification = changesOf(
    keyed(
      rows(before['verification']),
      (v) => text(v['requirementId'], '(no requirement)'),
      verificationText,
    ),
    keyed(
      rows(after['verification']),
      (v) => text(v['requirementId'], '(no requirement)'),
      verificationText,
    ),
    (key) => key,
  );
  return {
    sections,
    files,
    verification,
    total: sections.length + files.length + verification.length,
  };
}
