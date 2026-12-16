// The byte-identity rows' harness and their fixed inputs (_plans/one-citation-reader-and-shared-helpers.md,
// Phase 0, step 0.3). A row is `'<repo-relative file>:<function>'` and a `run` that calls today's code
// on fixed inputs; its output — a hex digest, a uuid, a slug, a text — is compared with `toEqual`
// against `<name>.json` beside this file. `ROGO_BASELINE_WRITE=1` writes the file instead of
// comparing (every row of the spec, sorted by id).
//
// Every leaf of a row's output is a string, so the stored file is objects of strings only (the
// formatter leaves that shape as it is written). `show` turns any other value into its JSON text.

/* eslint-disable security/detect-non-literal-fs-filename -- the stored file sits beside this one */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

export type Output = string | { readonly [key: string]: Output };

export interface Row {
  readonly id: string;
  readonly run: () => Output | Promise<Output>;
}

const WRITE = process.env['ROGO_BASELINE_WRITE'] === '1';

const byText = (a: string, b: string): number => a.localeCompare(b);

/** `<name>.json` beside this file, read row by row — or, under ROGO_BASELINE_WRITE=1, written. */
export interface StoredBaseline {
  /** The rows' ids and the stored file's, each sorted (writing: the rows' own). */
  idsOf(rows: readonly Row[]): { ids: string[]; stored: string[] };
  /** The row's output and its stored one (writing: kept for `flush`, and stored as it is). */
  outputOf(row: Row): Promise<{ actual: Output; stored: Output | undefined }>;
  /** Writing: every row's kept output to the file, sorted by id — refused when a row did not
   * run to its output. Comparing: nothing. */
  flush(rows: readonly Row[]): void;
}

export function storedBaseline(name: string): StoredBaseline {
  const file = fileURLToPath(new URL(`${name}.json`, import.meta.url));
  const stored = new Map<string, Output>(
    WRITE ? [] : Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, Output>),
  );
  const written = new Map<string, Output>();
  return {
    idsOf(rows) {
      const ids = rows.map((row) => row.id).toSorted(byText);
      return { ids, stored: WRITE ? ids : [...stored.keys()].toSorted(byText) };
    },
    async outputOf(row) {
      const actual = await row.run();
      if (!WRITE) return { actual, stored: stored.get(row.id) };
      written.set(row.id, actual);
      return { actual, stored: actual };
    },
    flush(rows) {
      if (!WRITE) return;
      const missing = rows.filter((row) => !written.has(row.id)).map((row) => row.id);
      if (missing.length > 0)
        throw new Error(`not written, rows without output: ${missing.join(', ')}`);
      const sorted = Object.fromEntries([...written].toSorted(([a], [b]) => byText(a, b)));
      writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
    },
  };
}

/** A value as a row's output: a string as it is, `undefined` named, anything else its JSON. */
export function show(value: unknown): string {
  if (typeof value === 'string') return value;
  // `undefined`, a function or a symbol has no JSON.
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return '<undefined>';
  }
  return JSON.stringify(value);
}

/** A failure to cut a function out of its file: never a row's output, always the row's failure. */
export function isExtractionFailure(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('extractFunction:');
}

/** What `fn` returns, shown — or what it threw, named. */
export async function attempt(fn: () => unknown): Promise<string> {
  try {
    return show(await fn());
  } catch (error: unknown) {
    if (isExtractionFailure(error)) throw error;
    // Node's own argument errors by their code: their wording is Node's, not the site's.
    const code = (error as { code?: unknown } | null)?.code;
    if (error instanceof Error && typeof code === 'string' && code.startsWith('ERR_')) {
      return `<throws ${error.name} ${code}>`;
    }
    return error instanceof Error
      ? `<throws ${error.name}: ${error.message}>`
      : `<throws ${show(error)}>`;
  }
}

/** `fn` over every named input, each output shown. */
export async function over<T>(
  inputs: Readonly<Record<string, T>>,
  fn: (input: T) => unknown,
): Promise<Record<string, string>> {
  const out: [string, string][] = [];
  for (const [label, input] of Object.entries(inputs))
    out.push([label, await attempt(() => fn(input))]);
  return Object.fromEntries(out);
}

// ── Fixed inputs ────────────────────────────────────────────────────────────────────────────

export const NON_ASCII = 'Риски — ü 日本';

/** Texts every digest and text row is run over. */
export const TEXTS = {
  empty: '',
  ascii: 'The quick brown fox jumps over the lazy dog.',
  nonAscii: NON_ASCII,
  crlf: 'line one\r\nline two\r\n',
  trailingNewline: 'line one\nline two\n',
} as const;

/**
 * Nested values with keys out of order: `B`/`a` and `é`/`z` sort differently by code unit and by
 * locale; `10`/`9` are integer keys; `undefined`, `null`, a Date and arrays with holes in them.
 */
export function nestedValue(): Record<string, unknown> {
  return {
    zeta: 1,
    alpha: {
      z: 'last by code unit, before é by locale',
      é: 'ü',
      Beta: [3, { b: 2, a: 1 }, null],
      _under: true,
      '10': 'ten',
      '9': 'nine',
    },
    [NON_ASCII]: NON_ASCII,
    crlf: 'a\r\nb',
    nothing: null,
    missing: undefined,
    list: [undefined, 'x', { y: undefined, x: 0 }, []],
    date: new Date('2026-10-29T12:00:00.000Z'),
    B: false,
    a: -0.5,
  };
}

/** The values every canonical-JSON copy is run over. */
export function jsonValues(): Record<string, unknown> {
  return {
    emptyObject: {},
    emptyArray: [],
    null: null,
    undefined,
    string: NON_ASCII,
    number: 42,
    nested: nestedValue(),
  };
}

/** Slug inputs: punctuation, leading and trailing separators, all non-ASCII, long. */
export const SLUG_INPUTS = {
  empty: '',
  ascii: 'Hello World',
  punctuation: 'Fix: the "login" bug (again)!',
  edges: '--Leading & trailing--',
  padded: '   padded   ',
  nonAscii: NON_ASCII,
  allNonAscii: 'Риски',
  mixed: 'Café Déjà-vu 2026',
  digits: '2026/10/29',
  underscores: 'snake_case_name',
  crlf: 'line one\r\nline two',
  long: `${'a'.repeat(70)} b`,
  // A 64-character cut that lands on the separator.
  cutOnDash: `${'a'.repeat(63)} bc`,
  onlySeparators: '-- !! --',
} as const;

// ── Fixed schema issues ─────────────────────────────────────────────────────────────────────

export interface FixedIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

/** A root issue, a field, a nested index, non-ASCII and a CRLF message. */
export const FEW_ISSUES: readonly FixedIssue[] = [
  { path: [], message: 'Expected an object at the root' },
  { path: ['title'], message: 'Too small: expected string to have >=1 characters' },
  { path: ['items', 0, 'id'], message: 'Invalid input' },
  { path: ['Риски', 'ü'], message: NON_ASCII },
  { path: ['notes'], message: 'line one\r\nline two' },
];

/** Past every cap a copy keeps (3, 5, 8 and 50): sixty issues. */
export const MANY_ISSUES: readonly FixedIssue[] = [
  ...FEW_ISSUES,
  ...Array.from({ length: 55 }, (_, index) => ({
    path: ['list', index],
    message: `issue ${String(index + 1)} of the list`,
  })),
];

/** A schema that refuses any value with exactly `issues`. */
export function issuesSchema(issues: readonly FixedIssue[]): z.ZodType {
  return z.unknown().superRefine((_value, ctx) => {
    for (const issue of issues) {
      ctx.addIssue({ code: 'custom', path: [...issue.path], message: issue.message });
    }
  });
}

/** The ZodError `issuesSchema(issues)` gives. */
export function zodErrorOf(issues: readonly FixedIssue[]): z.ZodError {
  const parsed = issuesSchema(issues).safeParse(null);
  if (parsed.success) throw new Error('the fixed schema accepted a value');
  return parsed.error;
}

/** The issue sets every issue-text row is run over; `noRoot` opens on a nested path. */
export const ISSUE_SETS = {
  few: FEW_ISSUES,
  many: MANY_ISSUES,
  noRoot: FEW_ISSUES.slice(2),
} as const;
